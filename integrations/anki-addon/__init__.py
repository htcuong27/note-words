import sqlite3
import subprocess
import threading
import time
from contextlib import closing
from html import escape
from pathlib import Path

from aqt import gui_hooks, mw
from aqt.utils import tooltip
from anki.lang import current_lang


SENTENCE = Path(__file__).with_name("sentence.js").read_text(encoding="utf-8")
DB = Path.home() / "Library/Application Support/com.notewords.macos/notewords.db"


def start_send(text):
    try:
        proc = subprocess.Popen(
            ["/usr/bin/osascript", "-l", "JavaScript", str(Path(__file__).with_name("send.js"))],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if proc.stdin:
            proc.stdin.write(text.encode("utf-8"))
            proc.stdin.close()
        return proc
    except OSError:
        return None


def reap_async(proc):
    def _wait():
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        except OSError:
            pass

    threading.Thread(target=_wait, daemon=True).start()


def save_and_check(text, context):
    try:
        with closing(
            sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True, timeout=2, isolation_level=None)
        ) as db:
            def lookup():
                return db.execute(
                    """SELECT context FROM words WHERE lower(word) = lower(?)
                       AND lang = coalesce((SELECT json_extract(value, '$.lang')
                       FROM kv_store WHERE key = 'app_config'), 'English') LIMIT 1""",
                    (text,),
                ).fetchone()

            existing = lookup()
            if existing and (existing[0].strip() or not context):
                return "duplicate"
            payload = f"NoteWords-Anki/1\n{text}\n{context}" if context else text
            proc = start_send(payload)
            if proc is None:
                return "error"

            deadline = time.monotonic() + 15.0
            try:
                while time.monotonic() < deadline:
                    row = lookup()
                    if row and (not context or row[0].strip() == context):
                        return "example" if context else "saved"
                    rc = proc.poll()
                    if rc is not None and rc != 0:
                        return "error"
                    time.sleep(0.05)
            finally:
                reap_async(proc)
    except sqlite3.Error:
        return "unverified"
    return "unverified"


def add_action(view, menu):
    text = view.selectedText().strip().strip(".,!?;:()[]{}\"'‘’“”«»—–").strip()
    if not text:
        return
    sentence = []
    view.evalWithCallback(SENTENCE, sentence.append)
    vi = current_lang.startswith("vi")
    action = menu.addAction("Lưu vào NoteWords" if vi else "Save to NoteWords")

    def save():
        if (len(text) > 60 or len(text.split()) > 5 or sum(map(str.isalpha, text)) < 2
                or any(c in text for c in "\n\r\t\u2029@<>=\\/{}[];") or text.lower().startswith("www.")):
            tooltip("Hãy chọn từ hoặc cụm từ ngắn." if vi else "Select a word or short phrase.")
            return

        word = escape(text)
        tooltip(f"Đang lưu {word}…" if vi else f"Saving {word}…", period=5000)

        def done(future):
            messages = {
                "example": (f"Đã lưu {word} kèm câu ví dụ", f"Saved {word} with example"),
                "saved": (f"Đã lưu {word} vào NoteWords", f"Saved {word} to NoteWords"),
                "duplicate": (f"{word} đã có trong NoteWords", f"{word} is already in NoteWords"),
                "error": ("Không thể gửi đến NoteWords.", "Could not send to NoteWords."),
                "unverified": (f"Chưa xác nhận được {word}. Hãy kiểm tra NoteWords.",
                               f"Save unconfirmed. Check NoteWords for {word}."),
            }
            tooltip(messages[future.result()][0 if vi else 1])

        def submit(context):
            if not context or text not in context or len(context) > 5000 or context.strip(" .!?") == text:
                context = ""
            mw.taskman.run_in_background(lambda: save_and_check(text, context), done, uses_collection=False)

        if sentence:
            submit(sentence[0])
        else:
            view.evalWithCallback(SENTENCE, submit)

    action.triggered.connect(save)


gui_hooks.webview_will_show_context_menu.append(add_action)
gui_hooks.editor_will_show_context_menu.append(add_action)
gui_hooks.reviewer_will_show_context_menu.append(lambda reviewer, menu: add_action(reviewer.web, menu))

# NoteWords Anki Add-on (macOS)

Anki desktop add-on (`notewords_macos`) that adds a **Save to NoteWords** / **Lưu vào NoteWords** item to Anki's webview, editor, and reviewer context menus on macOS.

> Moved from `macos-app/anki-addon/` to `integrations/anki-addon/`.

## How It Works

- **`__init__.py`** — Registers the context-menu hooks in Anki, validates the selected word/short phrase, forwards the selection (plus sentence context using the `NoteWords-Anki/1` protocol) to the NoteWords macOS app, and checks the local SQLite DB (`~/Library/Application Support/com.notewords.macos/notewords.db`, read-only) to confirm the save or detect duplicates.
- **`sentence.js`** — Extracts the surrounding English sentence for the current selection, traversing shadow roots used by Anki's editor fields.
- **`send.js`** — JXA script invoked via `/usr/bin/osascript -l JavaScript` that passes the payload to the macOS Service (`Save to NoteWords` / `Lưu vào NoteWords`).
- **`manifest.json`** — Anki add-on manifest (`package: notewords_macos`, `version: 1.0`).

## Requirements

- macOS with the NoteWords desktop app installed and its macOS Service enabled.
- Anki desktop (add-on files should be symlinked or copied into Anki's `addons21/notewords_macos/` directory).

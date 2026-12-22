# NoteWords — Personal Vocabulary & Spaced Repetition (SRS)

Hệ thống thu thập từ vựng cá nhân khi đọc web và ôn tập ngắt quãng (Spaced Repetition — thuật toán **SM-2**), sử dụng **Google Sheets** làm cơ sở dữ liệu miễn phí qua **Google Apps Script**.

---

## Kiến trúc dự án

```text
note-word/
├── backend-gas/       # Google Apps Script (Serverless REST API đọc/ghi Google Sheets)
│   └── Code.gs
├── extension/         # Chrome Extension (Manifest V3, React + Vite + Tailwind CSS)
│   ├── manifest.json
│   └── src/
├── web-app/           # Web App ôn tập Flashcard & quản lý từ vựng (React + Vite + Tailwind CSS)
│   └── src/
└── macos-app/         # Ứng dụng macOS native viết bằng Rust + Tauri v2 (SQLite, Menu Bar, TTS)
    ├── src/
    └── src-tauri/
```

1. **`extension/`**: Bôi đen từ tiếng Anh trên bất kỳ trang web nào để lưu nhanh từ vựng kèm câu ngữ cảnh (context), URL nguồn và tự động dịch nghĩa. Hỗ trợ **Web Highlighter** (opt-in, `CSS.highlights` + Shadow DOM Mini Recall Popover) và **Mini Cloze Drill 5 từ** ngay trong popup.
2. **`backend-gas/`**: Triển khai dưới dạng Web App trên Google Apps Script gắn với Google Sheet cá nhân (mặc định lưu vào tab `English`, hỗ trợ mở rộng đa ngôn ngữ). Tự động tổng hợp **Leech Radar** từ sheet `_ReviewLogs` (giữ nguyên schema 17 cột) và hỗ trợ lịch ôn SM-2 `standard` / `gentle`.
3. **`web-app/`**: Ứng dụng SPA giúp ôn tập từ đến hạn bằng Flashcard **SM-2** (`standard` / `gentle`), **Recall-First**, **Đoạn văn điền từ (Cloze Passage)** + **Vòng chốt sổ cuối buổi**, gợi ý **chừa ≥ 2 ký tự ẩn** (kèm gợi ý Tầng 2: TTS `0.7×`, IPA, đồng nghĩa), **Nhóm từ đồng nghĩa & So sánh sắc thái (Nuance Quiz)**, **Tự đặt câu (Sentence Production)**, **Collocations**, **Leech Radar** và **Hybrid AI** (0 đồng mặc định; tùy chọn BYOK Gemini Key hoặc Cloudflare Pages Function `/api/ai`).
4. **`macos-app/`**: Ứng dụng desktop native cho macOS dùng **Rust + Tauri v2** với cơ sở dữ liệu **SQLite cục bộ** (tìm kiếm & khởi động tức thì, hoạt động offline), thanh Menu Bar hiển thị số từ đến hạn, phím tắt toàn hệ thống `⌘⇧N` để thêm từ nhanh, phát âm native (`afplay` + macOS `say`), đồng bộ 2 chiều với Google Sheets (GAS), và tương thích đầy đủ các tính năng chống quên: **Leave-2-Hidden**, **Recall-First**, **Cloze Passage**, **Nhóm đồng nghĩa**, **Leech Radar** và **SM-2 `standard` / `gentle`**.

---

## Tính năng Ghi nhớ Chủ động (Active Recall Upgrade)

- **Gợi ý "Chừa ≥ 2 ký tự ẩn" (Leave-2-Hidden):** Khóa nút gợi ý chữ khi còn tối thiểu 2 ký tự ẩn (từ ≥ 4 ký tự điền được) hoặc 1 ký tự (từ 2–3 ký tự), sau đó chuyển sang gợi ý Tầng 2 (phát âm chậm `0.7×`, IPA, từ đồng nghĩa).
- **Recall-First & Chốt sổ cuối buổi:** Kiểm tra điền từ trước khi lật mặt Flashcard; từ bấm `Again` được đưa lại vào hàng đợi (+3 thẻ) và cuối buổi mời ôn bằng **Đoạn văn điền từ (Cloze Passage)**.
- **Nhóm từ đồng nghĩa, Sắc thái & Collocations (0 đồng mặc định):** Tự động gom cụm từ bằng Datamuse (`rel_syn`, `ml`, `rel_jjb`, `rel_jja`, `rel_trg`) + trùng nghĩa tiếng Việt (Union-Find), kèm modal so sánh sắc thái (Free Dictionary API hoặc AI) và trắc nghiệm `Nuance Quiz`.
- **Leech Radar (Từ hay quên):** Phát hiện từ cứng đầu từ `_ReviewLogs` (GAS) / `review_logs` (SQLite) mà không cần thêm cột Google Sheet, kèm lọc nhanh và nút **Giải cứu ngay**.
- **Hybrid AI tùy chọn (`/api/ai` + `0002_ai_cache.sql`):** Mặc định chạy 0 đồng hoàn toàn; hỗ trợ nâng cấp với Gemini API Key cá nhân (BYOK) hoặc Cloudflare Pages Function `/api/ai` (D1 cache + giới hạn lượt/ngày) cho Cloze Passage, So sánh sắc thái và chấm câu tự đặt.
- **Lịch ôn SM-2 Êm dịu (`gentle`) / Tiêu chuẩn (`standard`):** Tùy chọn bước đệm đầu nhẹ hơn (rep 0: `1/1/3d`, rep 1: `2/3/6d`, rep 2: `4/6/10d`) để giảm rơi rụng từ mới.

---

## Hướng dẫn cài đặt & Khởi chạy

### Yêu cầu hệ thống
- **Node.js** >= 18 và **npm**
- Tài khoản Google (Google Sheets + Apps Script)
- Trình duyệt Google Chrome / Chromium (cho Extension)

---

### Bước 1: Thiết lập Backend (`backend-gas/`)

1. Tạo một **Google Sheet** mới trên Google Drive.
2. Trên thanh menu của Google Sheet, chọn **Extensions (Tiện ích mở rộng)** → **Apps Script**.
3. Xóa nội dung mặc định trong file `Code.gs` và dán toàn bộ mã nguồn từ [`backend-gas/Code.gs`](./backend-gas/Code.gs) vào, sau đó nhấn **Save**.
4. Nhấn **Deploy** → **New deployment**:
   - **Select type**: chọn **Web app**
   - **Execute as**: `Me` (Chính tôi)
   - **Who has access**: `Anyone` (Bất kỳ ai — cần thiết để Extension & Web App gọi API không bị chặn CORS/OAuth)
5. Nhấn **Deploy**, cấp quyền truy cập Google Sheet + dịch tự động (`LanguageApp`), và sao chép đường dẫn **Web App URL** (`https://script.google.com/macros/s/.../exec`).

> Tab `English` cùng dòng tiêu đề cột sẽ được tự động khởi tạo ngay trong lần thêm/đọc từ đầu tiên.

---

### Bước 2: Chạy & Deploy Web App (`web-app/`)

```bash
cd web-app
npm install

# Chạy môi trường phát triển (http://localhost:5173)
npm run dev

# Build bản production (xuất ra thư mục web-app/dist)
npm run build
```

- Mở Web App trên trình duyệt → vào trang **Cài đặt (Settings)** → dán **GAS Web App URL** ở Bước 1 và lưu lại.
- **Deploy lên Cloudflare Pages** (tùy chọn):
  ```bash
  cd web-app
  npm run deploy
  ```

---

### Bước 3: Build & Cài đặt Chrome Extension (`extension/`)

```bash
cd extension
npm install
npm run build
```

1. Mở Chrome và truy cập `chrome://extensions/`.
2. Bật chế độ **Developer mode** (Chế độ dành cho nhà phát triển) ở góc trên bên phải.
3. Nhấn **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục **`extension/dist`**.
4. Nhấn vào biểu tượng **NoteWords** trên thanh công cụ trình duyệt:
   - Nhập **GAS Web App URL** (`https://script.google.com/macros/s/.../exec`).
   - Nhập **Web App URL** (ví dụ `http://localhost:5173` hoặc domain Cloudflare Pages của bạn).
   - Nhấn **Lưu cài đặt**.

---

### Bước 4: Build & Chạy ứng dụng macOS (`macos-app/` — Rust + Tauri v2)

Yêu cầu thêm: **Rust** (`rustc` / `cargo`) và **Xcode Command Line Tools** trên macOS.

```bash
cd macos-app
npm install

# Chạy chế độ phát triển
npm run tauri:dev

# Build ứng dụng macOS (.app & .dmg)
npm run tauri:build
```

File ứng dụng sau khi build nằm tại `macos-app/src-tauri/target/release/bundle/macos/NoteWords.app` (có thể kéo trực tiếp vào `/Applications`).

---

## Bảo mật & Quyền riêng tư

- Không có API URL hay thông tin tài khoản nào được hardcode trong mã nguồn.
- Đường dẫn `GAS_WEB_APP_URL` chỉ lưu cục bộ trên trình duyệt của bạn (`localStorage` trên Web App và `chrome.storage.sync` trên Extension).

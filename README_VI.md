# JARVIS — Bản chính thức nền tảng 0.1

Bản này **chạy được với LM Studio** sau khi cài các phụ thuộc và khởi động lõi v7, kèm giao diện chat trình duyệt **chỉ trên máy này**. Gói giữ nguyên bộ nhớ, lịch sử và logic MCP/v7 từ bản cậu chủ gửi. Đây **chưa phải JARVIS đầy đủ**: chưa có voice hai chiều ngắt lời, quan sát camera, điều khiển Windows đa ứng dụng hay iPhone từ xa.

## Chạy trên Windows 11

1. Cài Node.js (đã có ở máy cậu chủ), LM Studio. Dùng LM Studio tải và nạp Qwen3-4B cùng mô hình embedding Nomic như dự án cũ. Bật LM Studio Local Server tại `127.0.0.1:1234`.
2. Giải nén toàn bộ ZIP vào `Documents\JARVIS` **(không ghi đè thư mục JARVIS_TEST cũ)**.
3. Nhấp `CHECK.bat` để xem kết nối LM Studio.
4. Nhấp `START_JARVIS.bat`. Lần đầu chương trình chạy `npm ci` để cài phụ thuộc Node, cần Internet. Khi server mở, truy cập `http://127.0.0.1:3876`.
5. Bắt đầu chat. Lõi v7 giữ cách đề xuất lưu bộ nhớ và xác nhận như trước. Nếu muốn chạy qua terminal như cũ: `node jarvis_v7.js`.

**Giọng nói thử nghiệm:** Nhấp `START_VOICE.bat` (yêu cầu Python 3.11/3.12, microphone, Internet lần đầu). Phần này dùng `faster-whisper` CPU và giọng Windows SAPI; chỉ thử nghe và trả lời, **không có streaming duplex hoặc ngắt lời**. Không nên mở voice và giao diện chat cùng lúc vì có thể ghi chung lịch sử/bộ nhớ.

## Kiến trúc
- `jarvis_v7.js`: lõi gốc v7 được thêm định dạng phản hồi dành cho giao diện web. Logic bộ nhớ và MCP giữ nguyên.
- `core/bridge.js`: kết nối giao diện với lõi, xếp hàng yêu cầu.
- `app/`: giao diện chat chạy trên localhost, không cần Internet sau khi cài xong phụ thuộc và model.
- `voice/`: nguyên mẫu âm thanh từ gói cũ.
- `memory/`, `data/`: dữ liệu cũ, không tự xóa.
- `legacy/`: bản code cũ chỉ để tham khảo.

## Lưu ý
- Không mở cổng 3876 ra Internet. Bản web này chỉ lắng nghe 127.0.0.1; muốn dùng iPhone cần bổ sung xác thực trước khi cho phép truy cập mạng.
- Bản này chưa được kiểm tra trực tiếp trên Windows, LM Studio hoặc microphone của cậu chủ. Kiểm tra cú pháp và bộ test tĩnh không thay thế kiểm tra vận hành.
- Lỗi kết nối thường do LM Studio chưa chạy, model chưa nạp hoặc Node chưa cài đủ phụ thuộc.
- Những tệp `memory/` và `data/` có thông tin cá nhân. Không chia sẻ ZIP này công khai.
- `START_JARVIS.bat` không tự cài hệ thống hoặc ghi đè dữ liệu và không xóa bản gốc.

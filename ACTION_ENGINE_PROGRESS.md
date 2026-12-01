# BEN Action Engine — tiến độ và checkpoint

## Trạng thái phát triển

- Nhánh phát triển: `codex/ben-action-engine-20261202`.
- Nhánh production không bị checkout hoặc cập nhật; mọi thay đổi mới nằm trên nhánh này.
- `data/` là thư mục chưa theo dõi đã tồn tại trước công việc. Không đọc, stage, sửa hoặc xóa thư mục này.
- Checkpoint bảo toàn thay đổi source ban đầu: `1711ad3` (`Checkpoint existing BEN working changes`).
- Checkpoint sửa scheduler: `2a4e460` (`Fix cancellation for preempted model tasks`).
- Checkpoint adapter: `b8e3d1e` (`Align streaming options and gate image inputs`).
- Checkpoint Web/Browser + dependency security: `2a94e5b` (`Add isolated read-only web and browser tools`).

## Đã triển khai và bằng chứng

1. **Model Scheduler**: caller cancellation được giữ qua trạng thái preempt/requeue; Promise kết thúc lỗi khi caller hủy kể cả adapter phớt lờ abort. Regression test bao gồm queued, preempted và active-resolve-after-abort.
2. **Model Adapter**: streaming nhận cùng `temperature` như chat thường. Image content chỉ gửi khi profile khai báo `JARVIS_LLM_VISION=1`; mặc định `false`.
3. **Web Search / Fetch / Browser read-only**: plugin `web_access` chỉ được nạp vào tool list cho yêu cầu có hành động web rõ ràng. Tìm kiếm dùng template trong `config/action_engine.json` (có thể override bằng `JARVIS_WEB_SEARCH_TEMPLATE`). Fetch/browser dùng context Edge riêng, không đọc profile người dùng, không lưu cookie sau context; chỉ GET/HEAD, chặn download/WebSocket và từ chối đích nội bộ. Search, fetch, snapshot semantic và theo link GET có adapter.
4. **Dependency security**: `@lmstudio/sdk` bị gỡ sau khi xác nhận không có import source; MCP SDK vẫn là đường MCP. Zod chuyển sang 4.6.7; npm override ghim `cross-spawn` 7.1.2. `npm install` cuối báo 0 vulnerability. Chạy `npm audit` riêng sau đó không kết nối được registry DNS nên không lấy được báo cáo audit mới.
5. **Kiểm thử**:
   - Core regression sau checkpoint: 131 tests, 130 pass, 0 fail, 1 skip (Windows không cấp quyền symlink cho test).
   - Live Browser smoke với Edge 158: semantic snapshot và theo link trên fixture HTML cô lập, 834 ms; không truy cập Internet trong smoke này.
   - Live Web Search: truy vấn công khai trả 10 kết quả.
   - Live Web Fetch: trang MDN công khai trả đúng title và nội dung có “200”; output bị giới hạn 12.000 ký tự.
   - LM Studio `127.0.0.1:1234/v1/models` không phản hồi; chưa chạy hội thoại/tool call live qua Qwen trong phiên này.

## Ranh giới và quyết định hiện tại

- Giữ Agent Core, MCP, permission manifest và Memory Evidence Gate. Browser/Web chỉ nhận tool schema khi yêu cầu đã thể hiện ý định web; tool chỉ đọc.
- Không cho phép form submission, POST, giao dịch, đăng tải hoặc thay đổi tài khoản. `browser_follow_link` chỉ click liên kết semantic và tất cả request đi qua GET/HEAD policy.
- Node `vm`/Worker không được coi là sandbox. Code Execution và tự tạo/chạy tool chưa bật cho đến khi có sandbox hệ điều hành đã kiểm chứng trên Windows.
- Profile Qwen3-4B mặc định vision=false. Adapter nhận định dạng image OpenAI-compatible theo capability config, nhưng hiện không có VLM live xác nhận. Không khẳng định đã hiểu hình/video.
- Không đổi Persona, Memory, Voice hay dữ liệu người dùng.

## Việc cần tiếp tục

1. Mở rộng Agent Loop theo hướng task có trạng thái bền vững và tiếp tục được sau restart; hiện chỉ có queue hội thoại trong RAM, cùng workflow file cục bộ có preview/xác nhận nhưng chưa phục hồi sau restart.
2. Ràng buộc phục hồi: khôi phục chỉ trạng thái đã xác minh; job có side effect phải yêu cầu xác nhận lại sau restart, không phát lại tự động.
3. Tích hợp Browser interaction có xác nhận theo từng lớp side effect; giữ UIA semantic trước, không chiếm chuột/bàn phím vật lý.
4. Chọn và kiểm chứng Windows sandbox cho Code Execution/tool creation; nếu không có isolation đáng tin cậy thì giữ capability disabled.
5. Multimodal: xác nhận profile vision local hoạt động trước; sau đó thêm media manifest, video frame/time index và STT timestamps. Không coi frame sampling là hiểu video. Chỉ chấp nhận video understanding sau benchmark holdout có temporal, audio-grounded và event-timestamp scoring.
6. Kiểm thử end-to-end trên model live, trải nghiệm khi Voice đang hoạt động, RAM/VRAM, preemption/cancel và xác minh kết quả.

## Cách tiếp tục

Kiểm tra `git status` trước khi làm việc. Giữ nguyên `data/`; không rebase/reset nhánh checkpoint. Dùng các hash ở trên để quay lại lát cắt ổn định. Chạy hẹp regression theo thay đổi trước, rồi full `node --test core/tests/*.test.js` trước checkpoint tiếp theo.

## Checkpoint tiếp theo — tác vụ web nền bền vững (đang chờ commit)

- Nhánh vẫn là `codex/ben-action-engine-20261202`; checkpoint trước `293b73a`. Qwen3-4B là baseline và model chính. Qwen3.5-9B tạm hoãn tối ưu theo chỉ đạo Owner.
- Đã thêm hàng đợi web-read bền vững, một worker, trạng thái/tiến độ lưu atomic trong `%LOCALAPPDATA%\BEN\action_tasks` (có thể đổi thư mục qua `JARVIS_TASK_STATE_DIR`), phục hồi job đang chạy thành queued sau restart, hủy và xóa tường minh. Không truy cập Memory/history; chỉ GET/HEAD qua web tools đã đăng ký và read-only.
- Chat ưu tiên inference: live smoke xác nhận chat xen vào job nền, job bị preempt rồi chạy tiếp; hoàn tất chỉ khi Core trả evidence từ web read tool với URL nguồn. API task từ chối sai Origin và ý định ngoài web-read. Giao diện tác vụ nền được phục vụ cùng origin.
- Regression ngày 2026-12-02: `node --test core/tests/*.test.js` — 138 tests, 137 pass, 0 fail, 1 skip (Windows symlink permission unavailable).
- Live smoke với LM Studio/Qwen3-4B: pass; `chatDuringBackgroundMs=328`, job `completed`, 2 attempts (preempt/resume), 1 verified source; task còn nguyên sau restart. Smoke dùng project và state dir tạm rỗng, không mở dữ liệu người dùng.
- PoC AppContainer ở `evaluation/appcontainer_sandbox_smoke.ps1` chưa đạt. PowerShell cô lập thoát `0xC0000142`; phép chạy Node sau đó không qua `CreateProcessW` với môi trường allowlist (Win32 203). Các assertion biên file/network/process chưa chạy; không có bằng chứng sandbox đạt và không kích hoạt code execution/tool creation. Cần sửa harness/launch environment hoặc kiểm thử phương án sandbox khác trước khi bật.
- Multimodal vẫn chưa được xác minh live: model LM Studio có sẵn không khai báo capability `vision`; Qwen3-4B giữ làm baseline. Không tuyên bố hiểu ảnh/video.
- `data/` vẫn không được đọc hoặc stage. Các thay đổi cho checkpoint này là task manager, UI cùng origin, protocol evidence hẹp, tests, live smoke và progress note.

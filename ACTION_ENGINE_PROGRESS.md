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

## Checkpoint `894a3a4` — tác vụ web nền bền vững

- Nhánh vẫn là `codex/ben-action-engine-20261202`; checkpoint trước `293b73a`. Qwen3-4B là baseline và model chính. Qwen3.5-9B tạm hoãn tối ưu theo chỉ đạo Owner.
- Đã thêm hàng đợi web-read bền vững, một worker, trạng thái/tiến độ lưu atomic trong `%LOCALAPPDATA%\BEN\action_tasks` (có thể đổi thư mục qua `JARVIS_TASK_STATE_DIR`), phục hồi job đang chạy thành queued sau restart, hủy và xóa tường minh. Không truy cập Memory/history; chỉ GET/HEAD qua web tools đã đăng ký và read-only.
- Chat ưu tiên inference: live smoke xác nhận chat xen vào job nền, job bị preempt rồi chạy tiếp; hoàn tất chỉ khi Core trả evidence từ web read tool với URL nguồn. API task từ chối sai Origin và ý định ngoài web-read. Giao diện tác vụ nền được phục vụ cùng origin.
- Regression ngày 2026-12-02: `node --test core/tests/*.test.js` — 138 tests, 137 pass, 0 fail, 1 skip (Windows symlink permission unavailable).
- Live smoke với LM Studio/Qwen3-4B: pass; `chatDuringBackgroundMs=328`, job `completed`, 2 attempts (preempt/resume), 1 verified source; task còn nguyên sau restart. Smoke dùng project và state dir tạm rỗng, không mở dữ liệu người dùng.
- PoC AppContainer ở `evaluation/appcontainer_sandbox_smoke.ps1` chưa đạt. PowerShell cô lập thoát `0xC0000142`; phép chạy Node sau đó không qua `CreateProcessW` với môi trường allowlist (Win32 203). Các assertion biên file/network/process chưa chạy; không có bằng chứng sandbox đạt và không kích hoạt code execution/tool creation. Cần sửa harness/launch environment hoặc kiểm thử phương án sandbox khác trước khi bật.
- Multimodal vẫn chưa được xác minh live: model LM Studio có sẵn không khai báo capability `vision`; Qwen3-4B giữ làm baseline. Không tuyên bố hiểu ảnh/video.
- `data/` vẫn không được đọc hoặc stage. Checkpoint `894a3a4` gồm task manager, UI cùng origin, protocol evidence hẹp, tests, live smoke và progress note.

## Checkpoint tiếp theo — Computer Use semantic UIA và sandbox Windows

- Tiếp tục trên `codex/ben-action-engine-20261202`, từ `0824787`. Qwen3-4B vẫn là model chính; không gọi/tối ưu 9B.
- Đã mở rộng `plugins/computer_awareness.js` với scope UI Automation đọc-only cho các control ngữ nghĩa đang hiện trên foreground window. Chỉ đọc `ControlType`, `Name`, `AutomationId` và pattern hỗ trợ; không đọc `ValuePattern`, Edit, Document hoặc Text; không screenshot, focus, invoke, gửi chuột/phím hay chạy PowerShell do model cung cấp. Tree traversal giới hạn depth 5, 400 node, 60 control; subprocess timeout 8 giây. Vẫn opt-in qua `JARVIS_COMPUTER_AWARENESS=1`.
- Kiểm thử Computer Awareness: 12/12 đạt; PowerShell parser của script sinh ra đạt; assembly UIAutomationClient và năm static pattern ID có mặt. Đây là logic/fixture/runtime API validation; chưa chạy UIA trên cửa sổ desktop live để tránh đọc UI người dùng. Chưa có computer action/mutation.
- Full core regression: 139 tests, 138 pass, 0 fail, 1 skip (symlink permission unavailable).
- Trạng thái host đọc được: Windows edition registry là Home Single Language, build 26200 / 25H2; `wsl --status` báo WSL chưa cài; Docker/Podman không hiện diện. `processmodel.dll` và ba export sandbox thử nghiệm có mặt, nhưng chỉ thấy symbol không chứng minh backend chạy. Host còn 10.7 GB RAM khả dụng / 23.7 GB tổng tại lần đo.
- Windows Sandbox không được Microsoft hỗ trợ trên Home. WSL2/Podman là đường khả thi hơn: Podman chạy máy Linux WSL2, tài liệu yêu cầu quyền administrator để bật WSL và restart; tài liệu Podman Desktop nêu 6 GB RAM cho Podman Machine. RAM hiện khả dụng khiến chi phí cần đo lại khi Qwen/LM Studio và BEN cùng chạy. Chưa bật/cài gì.
- DISM feature-state query chỉ đọc trả Error 740 dù qua runner có escalation; trạng thái riêng của `VirtualMachinePlatform` chưa xác minh được. Cần admin shell để đọc và bật nếu Owner phê duyệt.
- Microsoft MXC có Node SDK và policy sandbox, nhưng source hiện gọi đây là public preview; trên Windows có Required telemetry trong release SDK, không phù hợp yêu cầu vận hành local. Source MXC báo BaseContainer build 26200 gặp `E_NOTIMPL` khi velocity keys chưa bật; AppContainer/BFS fallback cũng có giới hạn trên 25H2. Không tích hợp MXC hoặc bật feature flags.
- **Code Execution và Tool Creation vẫn disabled**: không có sandbox đạt boundary test. Điều kiện tiếp tục: được phép chạy admin one-time enable cho WSL2 + restart host, sau đó cài Podman/khởi tạo machine giới hạn tài nguyên; chỉ bật runner sau khi test deny filesystem, network, process escape, env secrets, timeout/resource cap và cleanup đạt. Không có fallback chạy code trên host.
- Tiếp theo: (1) khi WSL2/Podman có mặt, dựng một adapter sandbox chỉ đọc artifact từ scratch và trả stdout/stderr; chạy suite adversarial rồi live task mới nhiều bước; (2) xây pipeline tạo tool thành draft bất hoạt → validate → sandbox test → owner review → explicit enable; (3) test UIA live trên app synthetic không chứa dữ liệu người dùng, sau đó mới cân nhắc thao tác semantic có confirmation.
- WSL2 được Microsoft hỗ trợ trên Windows Home; bật `Windows Subsystem for Linux` và `Virtual Machine Platform` cần admin, virtualization firmware và restart. Tài liệu: [WSL Home FAQ](https://learn.microsoft.com/en-us/windows/wsl/faq), [WSL2 install prerequisites](https://learn.microsoft.com/en-us/windows/wsl/install-manual).
- Tài liệu nguồn đã đối chiếu: [Windows Sandbox edition/VM isolation](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/), [Podman Windows/WSL2 prerequisites](https://podman-desktop.io/docs/installation/windows-install), [WSL memory/CPU controls](https://learn.microsoft.com/en-us/windows/wsl/wsl-config), [Windows UI Automation](https://learn.microsoft.com/en-us/%20windows/apps/dev-tools/winapp-cli/ui-automation), [Microsoft MXC source](https://github.com/microsoft/mxc), [CreateProcessInSandbox API](https://learn.microsoft.com/en-us/windows/win32/secauthz/createprocessinsandbox).
- `data/` không được đọc, sửa, xóa hoặc stage. Không đổi Memory, Persona, MCP, Voice hoặc quyền hiện có.

## Checkpoint nghiên cứu sandbox — WSL/Podman không đủ làm ranh giới bảo mật

- HEAD lúc bắt đầu là `c6c0842` trên `codex/ben-action-engine-20261202`; `data/` chỉ còn là untracked và không được truy cập. Không cài phần mềm, bật Windows feature, chỉnh cấu hình hệ điều hành hay restart ở checkpoint này.
- Xác minh host: Windows Home Single Language, build 26200 / 25H2; WSL chưa cài. `wsl --status` trả thông báo chưa cài. Docker/Podman chưa có. Trạng thái Windows optional features/VBS chưa rõ do runner không được quyền truy vấn CIM/DISM.
- Bằng chứng bảo mật mới làm thay đổi lựa chọn: tài liệu bảo mật chính thức của Microsoft nói WSL distributions không phải ranh giới bảo mật với host hoặc các distro cùng user; để cô lập code không tin cậy, Microsoft khuyến nghị VM được quản lý riêng ngoài WSL: [WSL security model](https://github.com/microsoft/WSL/blob/master/doc/docs/technical-documentation/security.md). Vì vậy Podman/Docker trong WSL có thể hữu ích cho môi trường phát triển/đóng gói, nhưng chưa đủ căn cứ để bật chạy code do model sinh ra nhằm bảo vệ Windows host.
- So sánh: Docker Desktop + WSL2 là UX tốt nhưng daemon/backend và WSL integration làm thêm dịch vụ; ECI là Docker Business, nên không phù hợp yêu cầu không phụ thuộc phí. Podman Machine là daemonless/rootless, open source, giới hạn CPU/RAM/disk được; nhưng Windows vẫn dùng WSL VM và tài liệu Podman nêu 6GB RAM cho machine. WSL memory/CPU settings có phạm vi toàn cục; máy hiện từng đo 10.7GB RAM rỗi khi tổng 23.7GB, nên không chốt 6GB luôn bật. `podman machine start/stop` cho lifecycle theo nhu cầu, nhưng điều đó không nâng WSL lên thành security boundary. Tham khảo [Podman Machine](https://podman-desktop.io/docs/podman/creating-a-podman-machine), [Windows requirements](https://podman-desktop.io/docs/installation/windows-install), [WSL resource config](https://learn.microsoft.com/en-us/windows/wsl/wsl-config), [Docker ECI scope](https://docs.docker.com/desktop/enterprise/hardened-desktop/enhanced-container-isolation/).
- Windows Sandbox/Hyper-V không khả dụng theo edition Home. Native AppContainer là lựa chọn nhẹ và được Windows định nghĩa là security boundary: [Win32 App isolation](https://learn.microsoft.com/en-us/windows/security/book/application-security-application-isolation), [AppContainer launch](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer). Tuy nhiên PoC không vượt qua giai đoạn tạo profile. Chẩn đoán trong Codex execution environment: tiến trình hiện tại có `TokenIsAppContainer=True`; gọi `CreateAppContainerProfile` từ chính container này trả `E_INVALIDARG` trước khi tạo profile/khởi chạy Node. Đây chưa chứng minh API thất bại trên host Windows; không chạy tiến trình ngoài sandbox để né giới hạn.
- Nếu AppContainer native không thể xác minh từ host token, hướng bảo mật kế tiếp là VM Linux riêng (VirtualBox hoặc VMware) chạy theo nhu cầu, tắt network/shared folders/clipboard/guest integrations; giao tiếp qua kênh giới hạn có quota. VirtualBox 7.2 tài liệu hỗ trợ Windows x86-64, có snapshot/headless và cấu hình networking/clipboard; cần đánh giá xung đột VBS/Hyper-V trước cài, không tắt các tính năng bảo mật để ép tương thích: [VirtualBox install](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/installation.html), [networking/VM operations](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/working-with-vms.html), [Microsoft hypervisor compatibility note](https://learn.microsoft.com/en-us/troubleshoot/windows-client/application-management/virtualization-apps-not-work-with-hyper-v). VMware Workstation Pro được miễn phí cho cá nhân theo điều khoản hiện hành nhưng Broadcom nói sử dụng thương mại cần license; không chọn làm nền mặc định cho roadmap có thể tạo doanh thu: [Broadcom licensing FAQ](https://knowledge.broadcom.com/external/article/315616).
- Tài nguyên: không đo được benchmark VM trên host. Thiết kế thử nghiệm ban đầu nếu được duyệt là 2 vCPU, 3–4GB RAM, guest Linux tối giản, không chạy đồng thời với model inference khi memory headroom xuống thấp; cold start, RSS, CPU, disk growth phải đo trước khi tích hợp. Snapshot/rollback có chi phí disk và cần lifecycle dọn job ephemeral.
- Blocker cụ thể: cần một host process không nằm trong AppContainer để kiểm chứng AppContainer end-to-end (profile, path ACL, deny network/host files/process, timeout/kill, cleanup). Nếu host policy/token không cho tạo container hoặc runtime không dùng được, cần quyền administrator để cài/khởi tạo VM software; có thể cần restart nếu cài driver/enable virtualization. WSL2 cũng cần admin + restart nhưng không giải quyết isolation requirement nên chưa cài.
- Việc tiếp tục: (1) chạy AppContainer probe từ host-token process có kiểm soát; (2) nếu đạt adversarial boundary tests, dùng native AppContainer làm runner nhẹ, giữ WSL2 chưa cài; (3) nếu không đạt, xin Owner phê duyệt rõ VM software (VirtualBox ưu tiên kiểm tra trước), rồi mới yêu cầu admin/restart; (4) không bật Code Execution/Tool Creation cho đến khi có sandbox đạt kiểm chứng độc lập. Computer Use tiếp tục tách riêng qua UIA, app synthetic và confirmation boundary.

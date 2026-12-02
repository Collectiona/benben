# BEN / JARVIS local agent

BEN chạy Agent Core trên máy Windows và gửi suy luận tới LM Studio qua OpenAI-compatible API tại `127.0.0.1:1234`. Cấu hình mặc định dùng `qwen3-4b`; launcher nạp model với context 8192 và parallel 1 nếu model chưa được nạp. Sau khi cài dependency và model, vận hành không cần API cloud.

## Khởi chạy

1. Cài Node.js, LM Studio và các dependency của dự án bằng quy trình setup hiện có. Phần Voice cần Python cùng các dependency được hướng dẫn trong các script voice.
2. Nạp model chat Qwen3-4B và model embedding đã cấu hình trong LM Studio; bật local server tại `127.0.0.1:1234`.
3. Chạy `START_JARVIS.bat`, sau đó mở `http://127.0.0.1:3876` trên cùng máy.
4. Chạy `START_VOICE.bat` để dùng pipeline nhận dạng và tổng hợp giọng nói nếu đã cài dependency Voice.

`JARVIS_LLM_MODEL` đổi model ID mà không sửa Core. Model phải được LM Studio nạp và tương thích giao thức OpenAI Chat Completions. Tham số riêng của chat template đặt bằng `JARVIS_LLM_CHAT_TEMPLATE_KWARGS` dạng JSON; launcher chỉ đặt `enable_thinking:false` cho model mặc định Qwen3-4B. Có thể khai báo `JARVIS_LLM_CONTEXT_TOKENS`, `JARVIS_LLM_MAX_TOKENS`, `JARVIS_LLM_TOOL_CALLING=0` hoặc `JARVIS_LLM_STREAMING=0`; đây là cấu hình năng lực, không phải phép đo tự động khả năng model. Adapter kiểm tra lại hành vi bằng smoke test trước khi đổi model vận hành. Giao thức khác OpenAI Chat Completions cần adapter tương ứng; không đổi giao thức chỉ bằng model ID. `JARVIS_AGENT_MAX_STEPS` đặt giới hạn số bước đọc liên tiếp (mặc định 3, tối đa 8). `JARVIS_AUTO_EXTRACT=0` tắt đề xuất tự trích xuất bộ nhớ; mặc định vẫn bật.

## Phân tích ảnh và video local

- BEN Chat hỗ trợ đính kèm JPEG, PNG, WebP, MP4, WebM, MOV và MKV; route upload chỉ nhận cùng origin loopback, giới hạn 20 MiB/ảnh và 32 MiB/video, và xóa bản upload tạm sau lượt xử lý.
- Model chat vẫn là Qwen3-4B. Vision runtime tự tìm model LM Studio khai báo capability `vision`; có thể ghim ID bằng `JARVIS_VISION_MODEL` và đặt context bằng `JARVIS_VISION_CONTEXT_TOKENS` (mặc định 4096). Runtime chỉ nạp VLM khi cần và chỉ unload instance do chính BEN tạo. Model đã được chủ sở hữu nạp sẵn sẽ không bị unload.
- Khi model công bố reasoning option `off`, BEN dùng LM Studio native v1 streaming adapter; nếu không, dùng adapter OpenAI-compatible hiện có. Cả hai đường chỉ chuyển nội dung trả lời hiển thị; reasoning và tool-call event không phát ra Chat/Voice. Adapter native chỉ kết nối loopback.
- Video được lấy tối đa 12 khung hình thưa, mỗi khung tối đa 640 px. BEN nêu rõ khoảng lấy mẫu và timestamp gần đúng; đây không phải xem liên tục từng frame. Nếu video có audio, offline STT cần Python environment có các gói trong `voice/requirements.txt` cùng model Whisper đã có trong cache. Đặt `JARVIS_STT_PYTHON` nếu Python đó không nằm ở `.venv\Scripts\python.exe`; helper đặt chế độ offline và không tải model. Video có lời thoại có thể mất vài chục giây trên CPU hiện tại.
- Không cần sửa `START_JARVIS.bat`: launcher chỉ nạp Qwen. VLM chỉ được nạp theo yêu cầu; nếu LM Studio không công bố model vision local, BEN từ chối phân tích media thay vì gửi ra ngoài.

## Luồng Agent và quyền hạn

- Agent Core phân loại yêu cầu, khám phá tool đã đăng ký, kiểm tra schema/quyền, thực thi và đưa kết quả đã xác minh trở lại model. Tool không được cấp quyền chỉ vì model đề xuất.
- Tác vụ đọc nhiều bước chỉ đưa các tool read-only vào lượt tiếp theo; có giới hạn bước, chặn lặp thao tác, xử lý một lần lỗi bằng cách lập kế hoạch lại và không tuyên bố hoàn tất nếu không có dữ liệu xác minh.
- Tác vụ ghi theo workflow riêng phải hiển thị kế hoạch và chờ xác nhận. Quyền MCP và các giới hạn file hiện có tiếp tục được áp dụng.
- Memory Retrieval giữ Evidence Gate và provenance journal; nội dung suy luận của model không tự trở thành bằng chứng bộ nhớ.

## Streaming và điều phối

- Chat dùng `POST /api/chat-stream` (NDJSON); Voice dùng `POST /api/voice-stream`. Chỉ `delta.content` đã lọc được chuyển tiếp, không chuyển reasoning hoặc tool arguments cho Chat/TTS.
- Hủy yêu cầu đóng stream và gửi cancellation tới Core. Gửi yêu cầu chat tương tác mới khi một lượt đang chạy sẽ ưu tiên yêu cầu mới và hủy lượt trước; tác vụ ghi đang được xác nhận có thể dừng giữa các bước, nhưng một thao tác ghi nguyên tử đã bắt đầu có thể hoàn tất trước khi Core nhận hủy.
- Inference local được xếp hàng tuần tự. Tác vụ trích xuất bộ nhớ chạy mức ưu tiên nền và nhường lượt cho suy luận tương tác. Agent Core hiện vẫn có một lượt foreground tại một thời điểm; đây chưa phải hệ thống job nền có khả năng tạm dừng/tiếp tục tác vụ tùy ý.
- Voice Pipeline tách câu từ luồng văn bản, loại metadata nguồn bộ nhớ trước khi gửi câu sang TTS và hỗ trợ hủy lượt đang nói.

## Kiểm thử và đánh giá

```powershell
node --test core/tests/*.test.js
python -m unittest discover -s voice/tests -q
node evaluation/live_performance.cjs
```

`live_performance.cjs` gửi prompt tổng hợp tới LM Studio local và chỉ in thời gian, trạng thái stream, số ký tự và số liệu hệ thống; không in nội dung model. Benchmark live cần LM Studio cùng model đang chạy. Test suite Voice dùng server và TTS giả lập, không cần microphone.

## Tệp chính

- `jarvis_v7.js`: vòng đời yêu cầu Core, context Agent và nối model local.
- `core/tool_agent.js`: khám phá, định tuyến, giới hạn và xác minh chuỗi tool read-only.
- `core/model_scheduler.js`: tuần tự hóa suy luận local, ưu tiên lượt tương tác và nhường tài nguyên cho tác vụ nền.
- `core/bridge.js`: hàng đợi, streaming, ưu tiên và cancellation giữa giao diện với Core.
- `adapters/local_model.js`: adapter LM Studio, lọc thinking, streaming, diagnostics và xử lý phản hồi rỗng.
- `core/memory_service.js`: retrieval, Evidence Gate và provenance.
- `voice/voice_pipeline.py`, `voice/speech_text.py`: nhận stream, phân đoạn, làm sạch nội dung và chuyển câu sang TTS.

Server web chỉ bind vào loopback `127.0.0.1`; không mở cổng này ra mạng ngoài. Không xóa thư mục `memory/` hoặc dữ liệu trong `data/` để xử lý lỗi ứng dụng.

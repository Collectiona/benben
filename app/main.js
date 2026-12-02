const $ = id => document.getElementById(id);
const msg = $('messages'), form = $('form'), input = $('input'), mediaInput=$('media'), send = $('send'), status = $('status');
let activeRequest = null;
const taskLink=document.createElement('a');taskLink.href='/tasks.html';taskLink.textContent='Tác vụ nền';taskLink.style.cssText='color:#6bc8e6;font-size:13px;margin-left:12px';document.querySelector('header').append(taskLink);

function add(who, text, mine = false) {
  const box = document.createElement('div');
  box.className = 'bubble' + (mine ? ' mine' : '');
  const label = document.createElement('small');
  label.textContent = who;
  const textNode = document.createElement('div');
  textNode.textContent = text;
  box.append(label, textNode);
  msg.append(box);
  box.scrollIntoView({block:'end'});
  return box;
}

async function check() {
  try {
    const response = await fetch('/api/status');
    const state = await response.json();
    status.textContent = state.ready ? '● JARVIS sẵn sàng' : '● Đang khởi động lõi';
    status.style.color = state.ready ? '#92d8a9' : '#dcb671';
    if (!state.connected) status.textContent = '● Lõi đã dừng';
  } catch { status.textContent = '● Mất kết nối'; }
}
setInterval(check, 3000);
check();
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); form.requestSubmit(); }
});

send.addEventListener('click', event => {
  if (!activeRequest) return;
  event.preventDefault();
  activeRequest.abort();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const text = input.value.trim();
  const file=mediaInput?.files?.[0]||null;
  if (!text&&!file) return;
  // Pressing Enter while a turn is active sends the new turn at interactive
  // priority; the server cancels the previous request before dispatching it.
  if (activeRequest) activeRequest.abort();
  const question=text||'Hãy mô tả tệp media đính kèm.';
  add('Cậu chủ', file?`${question}\n[Tệp đính kèm: ${file.name}]`:question, true);
  input.value = '';
  if(mediaInput)mediaInput.value='';
  const waiting = add('JARVIS', 'Đang xử lý...');
  const output = waiting.lastChild;
  const controller = new AbortController();
  activeRequest = controller;
  send.textContent = 'Hủy';
  try {
    const endpoint=file?`/api/media-stream?question=${encodeURIComponent(question)}`:'/api/chat-stream';
    const response = await fetch(endpoint, {
      method:'POST', headers:{'Content-Type':file?.type||'application/json'},
      body:file||JSON.stringify({message:question}), signal:controller.signal
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', finalAnswer = '', gotDone = false;
    while (true) {
      const {value, done} = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), {stream:!done});
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        const eventData = JSON.parse(line);
        if (eventData.type === 'chunk') {
          finalAnswer += eventData.text || '';
          output.textContent = finalAnswer;
          waiting.scrollIntoView({block:'end'});
        } else if (eventData.type === 'done') {
          gotDone = true;
          output.textContent = eventData.answer || finalAnswer;
        } else if (eventData.type === 'error') throw new Error(eventData.message || 'Lỗi từ JARVIS Core');
      }
      if (done) break;
    }
    if (!gotDone) throw new Error('Luồng kết thúc trước khi có sự kiện done');
  } catch (error) {
    if (error.name === 'AbortError') output.textContent = 'Đã gửi yêu cầu hủy.';
    else output.textContent = 'Lỗi: ' + error.message;
  } finally {
    if (activeRequest === controller) {
      activeRequest = null;
      send.textContent = 'Gửi';
      input.focus();
    }
  }
});

let lastVoiceId = 0, voicePolling = false;
async function pollVoice() {
  if (voicePolling) return;
  voicePolling = true;
  try {
    const response = await fetch('/api/voice-turns');
    if (!response.ok) return;
    const data = await response.json();
    if (data.turns.length && data.turns.at(-1).id < lastVoiceId) lastVoiceId = 0;
    for (const turn of data.turns) {
      if (turn.id <= lastVoiceId) continue;
      add('Cậu chủ (Voice)', turn.message, true);
      add('JARVIS', turn.answer);
      lastVoiceId = turn.id;
    }
  } catch {} finally { voicePolling = false; }
}
setInterval(pollVoice, 1000);
pollVoice();

let lastNoticeId = 0, noticePolling = false;
async function pollNotices() {
  if (noticePolling) return;
  noticePolling = true;
  try {
    const response = await fetch(`/api/notices?after=${lastNoticeId}`);
    if (!response.ok) return;
    const data = await response.json();
    for (const notice of data.notices) {
      add('JARVIS · Đề xuất bộ nhớ', notice.text);
      lastNoticeId = notice.id;
    }
  } catch {} finally { noticePolling = false; }
}
setInterval(pollNotices, 1000);
pollNotices();

'use strict';

const crypto = require('node:crypto');

const APPROVE = /^(?:confirm action|xác nhận thao tác)\s+([a-f0-9]{16})$/iu;
const CANCEL = /^(?:cancel action|hủy thao tác)\s+([a-f0-9]{16})$/iu;
const TTL_MS = 5 * 60 * 1000;

function createConfirmedAction({ clock = Date.now, token = () => crypto.randomBytes(8).toString('hex') } = {}) {
  let pending = null;

  function clear() {
    if(process.env.JARVIS_DEBUG==='1')console.log('[ACTION CONFIRM]',JSON.stringify({event:'clear',hadPending:!!pending}));
    pending = null;
  }

  function prepare({ tool, args, execute }) {
    if (typeof tool !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(tool) ||
        !args || typeof args !== 'object' || Array.isArray(args) || typeof execute !== 'function') {
      throw new Error('Invalid action preview.');
    }
    const id = token();
    pending = { id, tool, args: structuredClone(args), execute, expires: clock() + TTL_MS };
    if(process.env.JARVIS_DEBUG==='1')console.log('[ACTION CONFIRM]',JSON.stringify({event:'prepared',tool}));
    return `Thao tác đang chờ xác nhận (hết hạn sau 5 phút):\n${tool}\n${JSON.stringify(args, null, 2)}\nConfirm action ${id}\nHoặc: Cancel action ${id}`;
  }

  async function handle(command, { voice = false, signal, checkAbort = s => s?.throwIfAborted?.() } = {}) {
    if (voice) return 'Xác nhận thao tác máy tính cần được thực hiện trong cửa sổ Chat.';
    const cancel = CANCEL.exec(String(command).trim());
    if (cancel) {
      if (!pending || pending.id !== cancel[1].toLowerCase()) return 'Không có thao tác tương ứng đang chờ xác nhận.';
      pending = null;
      return 'Đã hủy thao tác đang chờ.';
    }
    const approval = APPROVE.exec(String(command).trim());
    if (!approval) return 'Lệnh xác nhận thao tác không hợp lệ.';
    if(process.env.JARVIS_DEBUG==='1')console.log('[ACTION CONFIRM]',JSON.stringify({event:'confirm',pending:!!pending,tokenMatches:pending?.id===approval[1].toLowerCase(),expired:pending?clock()>=pending.expires:null}));
    if (!pending || pending.id !== approval[1].toLowerCase() || clock() >= pending.expires) {
      pending = null;
      return 'Không có thao tác hợp lệ đang chờ xác nhận.';
    }
    const action = pending;
    pending = null;
    checkAbort(signal);
    const result = await action.execute({ signal, checkAbort });
    return typeof result === 'string' ? result : JSON.stringify(result);
  }

  return { clear, prepare, handle, isCommand: value => APPROVE.test(String(value).trim()) || CANCEL.test(String(value).trim()) };
}

module.exports = { createConfirmedAction, TTL_MS };

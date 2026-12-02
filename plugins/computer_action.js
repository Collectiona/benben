'use strict';

const ACTION = require('../core/computer_action');

module.exports = ({ add, definition, ctx }) => {
  if (!ctx.wantsComputer || ctx.voice || typeof ctx.observeDesktop !== 'function') return;
  const text = { type: 'string' };
  let latest=null;
  add(definition('computer_inspect', 'Đọc cửa sổ foreground và các điều khiển UI Automation có tên. Hành động UI kế tiếp được ràng buộc phía máy chủ vào snapshot semantic mới nhất của lượt này. Chỉ đọc nhãn/ngữ nghĩa, không đọc giá trị nhập, tài liệu, ảnh, mật khẩu hoặc nội dung cá nhân.', {
    scope: { type: 'string', enum: ['foreground', 'windows', 'controls'] }
  }), async ({ scope }) => {
    const snapshot=await ctx.observeDesktop(scope);
    if(scope==='controls'&&snapshot.windows.length===1){
      latest={at:Date.now(),snapshot};
      return snapshot;
    }
    latest=null;
    return snapshot;
  }, { readOnly: true, category: 'computer' });
  add(definition('computer_ui_action', 'Đề xuất đúng một thao tác UI Automation trên control trong snapshot computer_inspect mới nhất. Dùng chính xác type, name, automationId của control và operation mà snapshot cho biết. Cửa sổ được lấy từ snapshot hiện hành phía máy chủ, không tự dựng định danh cửa sổ. Thao tác chỉ tạo preview cần xác nhận riêng; không chạy lệnh, gửi phím/chuột hay đọc nội dung trường nhập.', {
    control: { type: 'object', properties: {
      type: text, name: text, automationId: text
    }, required: ['type', 'name', 'automationId'], additionalProperties: false },
    operation: { type: 'string', enum: ['invoke', 'toggle', 'select', 'expand', 'collapse'] }
  }), async args => {
    if (typeof ctx.prepareAction !== 'function') throw new Error('Xác nhận thao tác UIA chưa được cấu hình.');
    if(!latest||Date.now()-latest.at>30000||latest.snapshot.windows.length!==1){
      const snapshot=await ctx.observeDesktop('controls');
      latest={at:Date.now(),snapshot};
    }
    if(latest.snapshot.scope!=='controls'||latest.snapshot.windows.length!==1)throw new Error('A fresh semantic controls snapshot is required.');
    const window=latest.snapshot.windows[0];
    if(!latest.snapshot.windows[0].controls.some(c=>c.type===args.control.type&&c.name===args.control.name&&c.automationId===args.control.automationId&&c.patterns.includes(({invoke:'Invoke',toggle:'Toggle',select:'SelectionItem',expand:'ExpandCollapse',collapse:'ExpandCollapse'})[args.operation])))throw new Error('Requested control or operation is absent from the latest semantic observation.');
    const validated = ACTION.validateArgs({window:{handle:window.handle,pid:window.pid,process:window.process,title:window.title},control:args.control,operation:args.operation});
    const preview=ctx.prepareAction({
      tool: 'computer_ui_action', args: validated,
      execute: async ({ signal }) => ACTION.formatResult(await ACTION.perform(validated, { signal }))
    });
    latest=null;
    return preview;
  }, { readOnly: false, category: 'computer' });
};

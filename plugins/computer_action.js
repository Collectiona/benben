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

  const controlSchema={type:'object',properties:{type:text,name:text,automationId:text},required:['type','name','automationId'],additionalProperties:false};
  const operations=['invoke','toggle','select','expand','collapse'];
  add(definition('computer_ui_plan', 'Tạo một kế hoạch UIA hữu hạn gồm 2–5 thao tác trên các control đã được xác minh trong snapshot computer_inspect mới nhất. Mỗi bước phải nêu control và operation chính xác. Server hiển thị toàn bộ kế hoạch trong một preview; không thao tác nào chạy trước exact owner confirmation. Khi được xác nhận, các bước chạy tuần tự; target được kiểm tra lại trước từng bước và kế hoạch dừng ngay ở lỗi đầu tiên. Không thêm bước, không retry mutation và không tự hoàn tác.', {
    actions:{type:'array',minItems:2,maxItems:5,items:{type:'object',properties:{control:controlSchema,operation:{type:'string',enum:operations}},required:['control','operation'],additionalProperties:false}}
  }), async ({actions}) => {
    if(typeof ctx.prepareAction!=='function')throw new Error('Xác nhận thao tác UIA chưa được cấu hình.');
    if(!Array.isArray(actions)||actions.length<2||actions.length>5)throw new Error('A UIA plan must contain between 2 and 5 actions.');
    if(!latest||Date.now()-latest.at>30000||latest.snapshot.scope!=='controls'||latest.snapshot.windows.length!==1){
      const snapshot=await ctx.observeDesktop('controls');
      latest={at:Date.now(),snapshot};
    }
    if(latest.snapshot.scope!=='controls'||latest.snapshot.windows.length!==1)throw new Error('A fresh semantic controls snapshot is required.');
    const window=latest.snapshot.windows[0];
    const patterns={invoke:'Invoke',toggle:'Toggle',select:'SelectionItem',expand:'ExpandCollapse',collapse:'ExpandCollapse'};
    const validated=actions.map((action,index)=>{
      if(!action||!operations.includes(action.operation)||!action.control)throw new Error(`UIA plan step ${index+1} is invalid.`);
      if(!window.controls.some(c=>c.type===action.control.type&&c.name===action.control.name&&c.automationId===action.control.automationId&&c.patterns.includes(patterns[action.operation])))throw new Error(`UIA plan step ${index+1} is absent from the latest semantic observation.`);
      return ACTION.validateArgs({window:{handle:window.handle,pid:window.pid,process:window.process,title:window.title},control:action.control,operation:action.operation});
    });
    const preview=ctx.prepareAction({
      tool:'computer_ui_plan',
      args:{window:{handle:window.handle,pid:window.pid,process:window.process,title:window.title},actions:validated.map(({control,operation})=>({control,operation}))},
      execute:async({signal,checkAbort=()=>{}})=>{
        const results=[];
        for(let i=0;i<validated.length;i++){
          try{
            checkAbort(signal);
            const result=await ACTION.perform(validated[i],{signal});
            results.push({step:i+1,...result});
          }catch(error){
            const cancelled=signal?.aborted||error?.name==='AbortError';
            const heading=cancelled
              ? `Kế hoạch UIA đã bị hủy tại bước ${i+1}; ${results.length}/${validated.length} bước trước có kết quả. Trạng thái bước hiện tại chưa xác minh; các bước còn lại chưa chạy.`
              : `Kế hoạch UIA dừng tại bước ${i+1}; ${results.length}/${validated.length} bước trước có kết quả. Trạng thái bước hiện tại chưa xác minh; các bước còn lại chưa chạy. Không tự retry hoặc hoàn tác.`;
            return [heading,...results.map(item=>ACTION.formatResult(item))].join('\n');
          }
        }
        return [`Kế hoạch UIA đã gửi đủ ${results.length}/${validated.length} thao tác. Kết quả của từng thao tác:`,...results.map(item=>ACTION.formatResult(item))].join('\n');
      }
    });
    latest=null;
    return preview;
  }, {readOnly:false,category:'computer'});
};

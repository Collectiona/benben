'use strict';

const crypto = require('node:crypto');
const ACTION = require('../core/computer_action');
const WINDOW_REF_TTL_MS = 30_000;
const CONTROL_PATTERNS = { invoke:'Invoke', toggle:'Toggle', select:'SelectionItem', expand:'ExpandCollapse', collapse:'ExpandCollapse' };
const REF_RE = /^[a-f0-9]{16}$/i;

module.exports = ({ add, definition, ctx }) => {
  if (!ctx.wantsComputer || ctx.voice || typeof ctx.observeDesktop !== 'function') return;
  const text = { type: 'string' };
  let inventory = null;
  const controlsByWindow = new Map();

  function sameWindow(a,b){return !!a&&!!b&&a.handle===b.handle&&a.pid===b.pid&&a.process===b.process&&a.title===b.title;}
  const displayWindow=({process,title})=>({process,title});
  function publicSnapshot(snapshot,windowRef){
    return {scope:'controls',windowRef:windowRef||undefined,windows:snapshot.windows.map(({handle,pid,...window})=>window),truncated:snapshot.truncated};
  }
  async function inspectWindowInventory(){
    const snapshot=await ctx.observeDesktop('windows');
    if(snapshot?.scope!=='windows'||!Array.isArray(snapshot.windows))throw new Error('A valid open-window inventory is required.');
    const refs=new Map();
    const rows=snapshot.windows.slice(0,30).map(window=>{
      const windowRef=crypto.randomBytes(8).toString('hex');
      refs.set(windowRef,{window:{handle:window.handle,pid:window.pid,process:window.process,title:window.title},at:Date.now()});
      return {windowRef,process:window.process,title:window.title};
    });
    inventory={at:Date.now(),refs};
    controlsByWindow.clear();
    return {scope:'windows',windows:rows,truncated:snapshot.truncated===true};
  }
  async function resolveControls(windowRef){
    if(windowRef===undefined||windowRef===null){
      let entry=controlsByWindow.get('foreground');
      if(!entry||Date.now()-entry.at>WINDOW_REF_TTL_MS){
        const snapshot=await ctx.observeDesktop('controls');
        if(snapshot?.scope!=='controls'||snapshot.windows?.length!==1)throw new Error('A fresh semantic controls snapshot is required.');
        entry={at:Date.now(),snapshot,window:snapshot.windows[0],allowBackground:false};
        controlsByWindow.set('foreground',entry);
      }
      return entry;
    }
    if(typeof windowRef!=='string'||!REF_RE.test(windowRef)||!inventory||Date.now()-inventory.at>WINDOW_REF_TTL_MS)throw new Error('The window reference is invalid or expired; inspect open windows again.');
    const row=inventory.refs.get(windowRef);
    if(!row)throw new Error('The window reference is not part of the latest inventory.');
    let entry=controlsByWindow.get(windowRef);
    if(entry&&Date.now()-entry.at<=WINDOW_REF_TTL_MS)return entry;
    const current=await ctx.observeDesktop('windows');
    const stillOpen=current?.scope==='windows'&&current.windows?.find(window=>sameWindow(window,row.window));
    if(!stillOpen)throw new Error('The selected window changed or closed; inspect open windows again.');
    const snapshot=await ctx.observeDesktop('controls',{windowHandle:row.window.handle});
    if(snapshot?.scope!=='controls'||snapshot.windows?.length!==1||!sameWindow(snapshot.windows[0],row.window))throw new Error('Could not obtain fresh semantic controls for the selected window.');
    entry={at:Date.now(),snapshot,window:snapshot.windows[0],allowBackground:true,windowRef};
    controlsByWindow.set(windowRef,entry);
    return entry;
  }
  function hasOperation(entry,control,operation){
    return entry.snapshot.windows[0].controls.some(c=>c.type===control?.type&&c.name===control?.name&&c.automationId===control?.automationId&&c.patterns.includes(CONTROL_PATTERNS[operation]));
  }
  function validatedAction(entry,control,operation){
    if(!hasOperation(entry,control,operation))throw new Error('Requested control or operation is absent from the latest semantic observation.');
    return ACTION.validateArgs({window:{handle:entry.window.handle,pid:entry.window.pid,process:entry.window.process,title:entry.window.title},control,operation,allowBackground:entry.allowBackground});
  }

  add(definition('computer_inspect', 'Kiểm tra cửa sổ foreground, danh sách giới hạn các cửa sổ đang mở hoặc các điều khiển UI Automation có tên. windowRef là mã tạm do máy chủ cấp. Chỉ đọc nhãn điều khiển; không đọc giá trị nhập, tài liệu, ảnh, mật khẩu hoặc nội dung cá nhân.', {
    scope: { type: 'string', enum: ['foreground', 'windows', 'controls'] },
    windowRef: { type:'string' }
  }, ['scope']), async ({ scope, windowRef }) => {
    if(scope==='windows')return inspectWindowInventory();
    if(scope==='foreground')return ctx.observeDesktop('foreground');
    const entry=await resolveControls(windowRef);
    return publicSnapshot(entry.snapshot,windowRef);
  }, { readOnly: true, category: 'computer' });

  add(definition('computer_ui_action', 'Chuẩn bị đúng một thao tác UI Automation dựa trên snapshot semantic mới nhất. windowRef tạm thời do máy chủ cấp có thể nhắm tới cửa sổ khác đang mở mà không lấy focus. Hiển thị đầy đủ ứng dụng, control và thao tác để Owner xác nhận chính xác; chưa có side effect trước xác nhận.', {
    windowRef:{type:'string'},
    control: { type: 'object', properties: { type:text, name:text, automationId:text }, required: ['type','name','automationId'], additionalProperties: false },
    operation: { type: 'string', enum: Object.keys(CONTROL_PATTERNS) }
  }, ['control','operation']), async args => {
    if(typeof ctx.prepareAction!=='function')throw new Error('UIA confirmation is not configured.');
    const entry=await resolveControls(args.windowRef);
    const validated=validatedAction(entry,args.control,args.operation);
    const previewArgs={window:displayWindow(validated.window),control:validated.control,operation:validated.operation};
    const preview=ctx.prepareAction({tool:'computer_ui_action',args:previewArgs,execute:async({signal})=>ACTION.formatResult(await ACTION.perform(validated,{signal}))});
    controlsByWindow.clear();
    return preview;
  }, { readOnly: false, category: 'computer' });

  const controlSchema={type:'object',properties:{type:text,name:text,automationId:text},required:['type','name','automationId'],additionalProperties:false};
  const actionSchema={type:'object',properties:{windowRef:{type:'string'},control:controlSchema,operation:{type:'string',enum:Object.keys(CONTROL_PATTERNS)}},required:['control','operation'],additionalProperties:false};
  add(definition('computer_ui_plan', 'Chuẩn bị kế hoạch hữu hạn gồm 2–5 thao tác UI Automation chính xác, dựa trên các snapshot semantic mới nhất. Các bước có thể nhắm tới những cửa sổ khác nhau trong danh sách windowRef do máy chủ cấp. Hiển thị đầy đủ từng ứng dụng, control và thao tác; chỉ chạy sau exact owner confirmation. Các bước chạy tuần tự, xác minh lại từng target, dừng ở lỗi đầu tiên, không retry hoặc hoàn tác.', {
    actions:{type:'array',minItems:2,maxItems:5,items:actionSchema}
  }), async ({actions}) => {
    if(typeof ctx.prepareAction!=='function')throw new Error('UIA confirmation is not configured.');
    if(!Array.isArray(actions)||actions.length<2||actions.length>5)throw new Error('A UIA plan must contain between 2 and 5 actions.');
    const validated=[];
    for(let i=0;i<actions.length;i++){
      const action=actions[i];
      if(!action||!Object.keys(CONTROL_PATTERNS).includes(action.operation)||!action.control)throw new Error(`UIA plan step ${i+1} is invalid.`);
      const entry=await resolveControls(action.windowRef);
      try{validated.push(validatedAction(entry,action.control,action.operation));}
      catch(error){throw new Error(`UIA plan step ${i+1}: ${error.message}`);}
    }
    const distinct=new Map(validated.map(action=>[`${action.window.handle}:${action.window.pid}`,action.window]));
    const previewArgs=distinct.size===1
      ? {window:displayWindow(validated[0].window),actions:validated.map(({control,operation})=>({control,operation}))}
      : {actions:validated.map(({window,control,operation})=>({window:displayWindow(window),control,operation}))};
    const preview=ctx.prepareAction({
      tool:'computer_ui_plan',args:previewArgs,
      execute:async({signal,checkAbort=()=>{}})=>{
        const results=[];
        for(let i=0;i<validated.length;i++){
          try{checkAbort(signal);results.push({step:i+1,...await ACTION.perform(validated[i],{signal})});}
          catch(error){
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
    controlsByWindow.clear();
    return preview;
  }, {readOnly:false,category:'computer'});
};

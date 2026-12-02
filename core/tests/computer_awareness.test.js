'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const observer=require('../../plugins/computer_awareness');
const {runToolAgent}=require('../tool_agent');
const {createRegistry}=require('../tool_registry');
const row={handle:'A12',pid:42,process:'test-app',title:'Unseen document'};
const fixture=scope=>({scope,windows:[row],truncated:false});
test('explicit window observation recognizes different queries without app-specific rules',()=>{
 for(const q of ['Tôi đang dùng ứng dụng gì?','Cửa sổ đang hoạt động','What app am I using?'])assert.equal(observer.match(q)?.scope,'foreground',q);
 for(const q of ['Liệt kê các cửa sổ đang mở','Máy tính đang mở những ứng dụng nào?','What windows are open?'])assert.equal(observer.match(q)?.scope,'windows',q);
 for(const q of ['Xin chào','Ai tạo ra iPhone?','Mở Notepad','Đừng liệt kê các cửa sổ đang mở','Ví dụ: tôi đang dùng ứng dụng gì?','Ứng dụng là gì?'])assert.equal(observer.match(q),null,q);
});
test('snapshot parser validates scope, data bounds and foreground count',()=>{
 assert.deepEqual(observer.parseSnapshot(JSON.stringify(fixture('foreground')),'foreground'),fixture('foreground'));
 assert.throws(()=>observer.parseSnapshot(JSON.stringify(fixture('windows')),'foreground'));
 assert.throws(()=>observer.parseSnapshot(JSON.stringify({scope:'foreground',windows:[row,row]}),'foreground'));
 assert.throws(()=>observer.parseSnapshot(JSON.stringify({scope:'windows',windows:[{...row,pid:0}]}),'windows'));
 const result=observer.parseSnapshot(JSON.stringify({scope:'windows',windows:Array(31).fill(row)}),'windows');
 assert.equal(result.windows.length,30);assert.equal(result.truncated,true);
});
test('UI Automation observation is bounded, semantic and never injects input or reads edit values',async()=>{
 for(const q of ['Cho tôi biết những nút và điều khiển nào đang hiển thị trong cửa sổ hiện tại','Những thành phần giao diện nào có thể tương tác','What controls are available in the active window'])assert.equal(observer.match(q)?.scope,'controls',q);
 assert.equal(observer.match('Mở Notepad'),null);
 const controls=[{type:'Button',name:'Synthetic Continue',automationId:'continue',patterns:['Invoke']},{type:'CheckBox',name:'Enable preview',automationId:'preview',patterns:['Toggle']}];
 const snapshot={scope:'controls',windows:[{...row,controls}],truncated:false};let called=0;
 const run=(exe,args,opts,cb)=>{called++;assert.match(exe,/powershell\.exe$/i);assert.equal(opts.shell,false);assert.equal(opts.windowsHide,true);assert.equal(opts.timeout,8000);assert.equal(opts.maxBuffer,128*1024);const script=Buffer.from(args.at(-1),'base64').toString('utf16le');assert.match(script,/UIAutomationClient/);assert.match(script,/IsOffscreen/);assert.doesNotMatch(script,/SendInput|SendKeys|SetForegroundWindow|ValuePattern/);cb(null,JSON.stringify(snapshot));};
 assert.deepEqual(await observer.observe('controls',{platform:'win32',run}),snapshot);assert.equal(called,1);
 assert.match(observer.format(snapshot),/Synthetic Continue/);assert.match(observer.format(snapshot),/Toggle/);
 assert.doesNotMatch(observer.format(snapshot),/secret|document body/i);
 assert.throws(()=>observer.parseSnapshot(JSON.stringify({scope:'controls',windows:[{...row,controls:[{type:'Edit',name:'Sensitive',automationId:'x',patterns:[]}]}]}),'controls'));
 assert.throws(()=>observer.parseSnapshot(JSON.stringify({scope:'controls',windows:[{...row,controls:Array(61).fill(controls[0])}]}),'controls'));
});
test('targeted UI Automation observation accepts only a bounded server window handle',async()=>{
 const snapshot={scope:'controls',windows:[{...row,controls:[]}],truncated:false};let decoded='';
 const run=(_,args,__,cb)=>{decoded=Buffer.from(args.at(-1),'base64').toString('utf16le');cb(null,JSON.stringify(snapshot));};
 assert.deepEqual(await observer.observe('controls',{platform:'win32',windowHandle:'A12',run}),snapshot);
 assert.ok(decoded.includes("$targetHandle='A12'"));
 await assert.rejects(observer.observe('controls',{platform:'win32',windowHandle:'A12;Write-Output bad',run}),/Invalid UI Automation window target/);
 await assert.rejects(observer.observe('foreground',{platform:'win32',windowHandle:'A12',run}),/Invalid UI Automation window target/);
});
test('optional PID allowlist rejects malformed input and filters before reading window titles',async()=>{
 assert.equal(observer.parseAllowedPids(undefined),null);
 assert.deepEqual(observer.parseAllowedPids('123, 456'),[123,456]);
 for(const value of ['0','123,123','1;Write-Output bad',Array(33).fill('1').join(','),'2147483648'])assert.throws(()=>observer.parseAllowedPids(value));
 const previous=process.env.JARVIS_COMPUTER_ALLOWED_PIDS;process.env.JARVIS_COMPUTER_ALLOWED_PIDS='123,456';
 try{
  let decoded='';
  const run=(_,args,__,cb)=>{decoded=Buffer.from(args.at(-1),'base64').toString('utf16le');cb(null,JSON.stringify({scope:'windows',windows:[],truncated:false}));};
  await observer.observe('windows',{platform:'win32',run});
  assert.match(decoded,/\$allowedPids=@\(123,456\)/);
  assert.ok(decoded.indexOf('Array.IndexOf(allowedPids,(int)pid)')<decoded.indexOf('GetWindowText(h,title,title.Capacity)'), 'PID filtering must happen before retrieving any window title.');
 }finally{if(previous===undefined)delete process.env.JARVIS_COMPUTER_ALLOWED_PIDS;else process.env.JARVIS_COMPUTER_ALLOWED_PIDS=previous;}
});
test('Windows observer uses fixed command, bounded subprocess and fails closed',async()=>{
 let invoked=0;
 const run=(exe,args,opts,cb)=>{
   invoked++;assert.match(exe,/powershell\.exe$/i);assert.equal(opts.shell,false);assert.equal(opts.windowsHide,true);assert.equal(opts.timeout,8000);
   assert.ok(args.includes('-EncodedCommand'));
   const command=Buffer.from(args.at(-1),'base64').toString('utf16le');
   assert.match(command,/GetForegroundWindow/);
   cb(null,JSON.stringify(fixture('foreground')));
 };
 assert.deepEqual(await observer.observe('foreground',{platform:'win32',run}),fixture('foreground'));
 await assert.rejects(observer.observe('bad; run anything',{platform:'win32',run}));
 await assert.rejects(observer.observe('foreground',{platform:'linux',run}));
 const controller=new AbortController();controller.abort();
 await assert.rejects(observer.observe('foreground',{platform:'win32',run,signal:controller.signal}));
 assert.equal(invoked,1);
 await assert.rejects(observer.observe('foreground',{platform:'win32',run:(_,__,___,cb)=>cb(Error('timeout'))}));
});
test('enabled observation returns real executor data without inference, memory or tool schemas',async()=>{
 let observations=0;
 const ctx={checkAbort:s=>s?.throwIfAborted(),observeDesktop:async scope=>{observations++;return fixture(scope);},peekMemory:async()=>{throw Error('unexpected memory');},chat:async()=>{throw Error('unexpected inference');}};
 assert.equal(createRegistry(ctx).tools.length,0);
 assert.match(await runToolAgent('Tôi đang dùng ứng dụng gì?',[],ctx),/test-app — Unseen document/);
 assert.match(await runToolAgent('Liệt kê các cửa sổ đang mở',[],ctx),/test-app/);
 assert.equal(observations,2);
 let inference=0;
 ctx.peekMemory=undefined;ctx.chat=async(_,opts)=>{inference++;assert.deepEqual(opts.tools,[]);return {content:'Tôi đây.'};};
 await runToolAgent('Xin chào',[],ctx);
 await runToolAgent('Đừng liệt kê các cửa sổ đang mở',[],ctx);
 assert.equal(observations,2);assert.equal(inference,2);
});
test('failed observation does not fabricate desktop state or fallback to model',async()=>{
 const ctx={checkAbort(){},observeDesktop:async()=>{throw Error('access denied');},chat:async()=>{throw Error('unexpected inference');}};
 assert.match(await runToolAgent('Tôi đang dùng ứng dụng gì?',[],ctx),/chưa lấy được trạng thái/);
});

test('application presentation groups windows, excludes desktop shell and duplicate hosts, and preserves raw snapshot',()=>{
 const rows=[
   {...row,process:'brave',title:'Tab 1'},
   {...row,process:'brave',title:'Tab 2'},
   {...row,process:'explorer',title:'Program Manager'},
   {...row,process:'explorer',title:'Documents'},
   {...row,process:'SystemSettings',title:'Settings'},
   {...row,process:'ApplicationFrameHost',title:'Settings'},
   {...row,process:'Spotify',title:'Music'},
   {...row,process:'new-app',title:'Unknown application'},
   {...row,process:'other-app',title:'Another application'}
 ];
 const snapshot={scope:'windows',windows:rows,truncated:false};
 const original=JSON.stringify(snapshot);
 assert.deepEqual(observer.displayApps(rows),['brave','explorer','SystemSettings','Spotify','new-app','other-app']);
 const spoken=observer.format(snapshot,{voice:true});
 assert.match(spoken,/6 nhóm ứng dụng/);assert.match(spoken,/1 nhóm khác/);
 assert.doesNotMatch(spoken,/Program Manager|ApplicationFrameHost|Tab 1/);
 assert.doesNotMatch(observer.format(snapshot),/Program Manager|ApplicationFrameHost|Tab 1/);
 assert.equal(JSON.stringify(snapshot),original);
});

test('voice wake name without comma does not require model for explicit observation',async()=>{
 let read=0;const ctx={voice:true,checkAbort(){},observeDesktop:async scope=>{read++;return fixture(scope)},chat:async()=>{throw Error('unexpected inference')}};
 assert.match(await runToolAgent('Ben tôi đang dùng ứng dụng nào',[],ctx),/test-app/);
 assert.equal(read,1);
});
test('noisy speech selects registered observation with one bounded intent call, then fresh evidence',async()=>{
 for(const [q,scope] of [['Ben, tôi đang dùng bản dụng nào?','foreground'],['Ben lựa kê các câu sổ đang mở','windows'],['Ben liệt kê các cửu sổ đang mở','windows']]){
  let calls=0,observations=0;
  const ctx={voice:true,checkAbort(){},observeDesktop:async actual=>{assert.equal(actual,scope);observations++;return fixture(actual)},chat:async(messages,opts)=>{
    calls++;assert.equal(opts.maxTokens,12);assert.equal(opts.temperature,0);assert.deepEqual(opts.tools,[]);
    const input=JSON.parse(messages.at(-1).content);
    assert.ok(input.recentUserTurns.includes('Tôi đang hỏi về máy tính'));
    assert.ok(input.choices.length>0);return {content:'1'};
  }};
  assert.match(await runToolAgent(q,[{role:'user',content:'Tôi đang hỏi về máy tính'},{role:'assistant',content:'Tôi nghe đây.'}],ctx),/test-app/);
  assert.equal(calls,1);assert.equal(observations,1);
 }
});
test('unresolved observation uses neither stale assistant facts nor mutation tools',async()=>{
 let calls=0,observations=0,peeks=0;
 const ctx={voice:true,checkAbort(){},wantsFiles:true,observeDesktop:async()=>{observations++;return fixture('foreground')},peekMemory:async()=>{peeks++;return []},chat:async(messages,opts)=>{
   calls++;assert.deepEqual(opts.tools,[]);
   if(calls===1)return {content:'0'};
   assert.doesNotMatch(JSON.stringify(messages),/STALE-BROWSER-NAME/);
   assert.match(messages[0].content,/Chưa có quan sát máy tính mới/);
   return {content:'Cậu chủ đang hỏi tên ứng dụng đang dùng phải không?'};
 }};
 const answer=await runToolAgent('Ben tôi đang dùng muốn dụng gì?', [{role:'user',content:'Hỏi ứng dụng đang dùng'},{role:'assistant',content:'STALE-BROWSER-NAME'}],ctx);
 assert.match(answer,/\?$/);assert.equal(calls,2);assert.equal(observations,0);assert.equal(peeks,0);
});
test('wake-prefixed negation cannot authorize fuzzy observation',async()=>{
 let calls=0;const ctx={voice:true,checkAbort(){},observeDesktop:async()=>{throw Error('must not observe')},chat:async(_,opts)=>{calls++;assert.notEqual(opts.maxTokens,12);return {content:'Được, tôi sẽ không kiểm tra.'}}};
 await runToolAgent('Ben đừng liệt kê các cửa sổ đang mở',[],ctx);
 assert.equal(calls,1);
});
test('intent shortlist discovers unrelated synthetic capabilities without app-name rules',()=>{
 const {shortlist}=require('../observation_intent');
 const descriptor={name:'sensor_read',intents:[{args:{scope:'temperature'},description:'Đọc nhiệt độ thiết bị',examples:['Nhiệt độ thiết bị hiện tại là bao nhiêu']}]};
 assert.equal(shortlist('Nhiệt độ thiết bì hiện tại là bao nhiêu',[descriptor])[0].name,'sensor_read');
 assert.deepEqual(shortlist('Xin chào',[descriptor]),[]);
});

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

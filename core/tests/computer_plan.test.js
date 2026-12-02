'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runToolAgent}=require('../tool_agent');
const {createConfirmedAction}=require('../confirmed_action');
const ACTION=require('../computer_action');
const {createRegistry}=require('../tool_registry');

const window={handle:'A12',pid:42,process:'synthetic-app',title:'Synthetic dialog'};
const controls=['Continue','Next','Finish'].map((name,index)=>({type:'Button',name,automationId:`button-${index}`,patterns:['Invoke']}));
const snapshot={scope:'controls',windows:[{...window,controls}],truncated:false};
const actions=controls.slice(0,2).map(control=>({control:{type:control.type,name:control.name,automationId:control.automationId},operation:'invoke'}));
const call=(name,args,id)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});

test('computer UI plan is discoverable but does not execute before exact confirmation',async t=>{
  const original=ACTION.perform;
  t.after(()=>{ACTION.perform=original;});
  const performed=[];
  ACTION.perform=async args=>{performed.push(args.control.name);return {performed:true,operation:args.operation,control:args.control.name,verified:false};};
  const approval=createConfirmedAction({token:()=> '0123456789abcdef'});
  let reads=0,turn=0;
  const ctx={wantsComputer:true,voice:false,signal:undefined,checkAbort(){},maxAgentSteps:4,
    observeDesktop:async scope=>{reads++;assert.equal(scope,'controls');return snapshot;},
    prepareAction:value=>approval.prepare(value),
    chat:async(messages,options)=>{
      turn++;
      assert.ok(options.tools.some(item=>item.function.name==='computer_ui_plan'));
      if(turn===1)return {tool_calls:[call('computer_inspect',{scope:'controls'},'read-1')]};
      return {tool_calls:[call('computer_ui_plan',{actions},'plan-1')]};
    }};
  const preview=await runToolAgent('Click the Continue button and then the Next button in the current desktop window.',[],ctx);
  assert.match(preview,/computer_ui_plan/);
  assert.match(preview,/Confirm action 0123456789abcdef/);
  assert.equal(reads,1);
  assert.deepEqual(performed,[]);
  const result=await approval.handle('Confirm action 0123456789abcdef');
  assert.match(result,/đã gửi đủ 2\/2 thao tác/);
  assert.match(result,/InvokePattern/);
  assert.deepEqual(performed,['Continue','Next']);
});

test('computer UI plan stops at the first failed target and never retries later steps',async t=>{
  const original=ACTION.perform;
  t.after(()=>{ACTION.perform=original;});
  const attempted=[];
  ACTION.perform=async args=>{attempted.push(args.control.name);if(args.control.name==='Next')throw Error('target changed');return {performed:true,operation:args.operation,control:args.control.name,verified:false};};
  const approval=createConfirmedAction({token:()=> '1122334455667788'});
  const registry=createRegistry({wantsComputer:true,voice:false,observeDesktop:async()=>snapshot,prepareAction:value=>approval.prepare(value)});
  const entry=registry.resolve(call('computer_ui_plan',{actions:[...actions,{control:{type:'Button',name:'Finish',automationId:'button-2'},operation:'invoke'}]},'plan-2'));
  assert.ok(entry);
  const preview=await entry.execute(entry.args);
  assert.match(preview,/Confirm action 1122334455667788/);
  assert.deepEqual(attempted,[]);
  const result=await approval.handle('Confirm action 1122334455667788');
  assert.match(result,/dừng tại bước 2; 1\/3 bước trước có kết quả/);
  assert.match(result,/Trạng thái bước hiện tại chưa xác minh/);
  assert.match(result,/Không tự retry hoặc hoàn tác/);
  assert.deepEqual(attempted,['Continue','Next']);
});

test('an aborted UI plan stops before starting the next operation',async t=>{
  const original=ACTION.perform;
  t.after(()=>{ACTION.perform=original;});
  const controller=new AbortController();
  const attempted=[];
  ACTION.perform=async args=>{attempted.push(args.control.name);controller.abort();return {performed:true,operation:args.operation,control:args.control.name,verified:false};};
  const approval=createConfirmedAction({token:()=> 'aabbccddeeff0011'});
  const registry=createRegistry({wantsComputer:true,voice:false,observeDesktop:async()=>snapshot,prepareAction:value=>approval.prepare(value)});
  const entry=registry.resolve(call('computer_ui_plan',{actions},'plan-abort'));
  const preview=await entry.execute(entry.args);
  assert.match(preview,/Confirm action aabbccddeeff0011/);
  const result=await approval.handle('Confirm action aabbccddeeff0011',{signal:controller.signal});
  assert.match(result,/đã bị hủy tại bước 2; 1\/2 bước trước có kết quả/);
  assert.match(result,/Trạng thái bước hiện tại chưa xác minh/);
  assert.deepEqual(attempted,['Continue']);
});

test('computer UI plan rejects a control or operation not present in fresh semantic UI state',async()=>{
  let previews=0;
  const registry=createRegistry({wantsComputer:true,voice:false,observeDesktop:async()=>snapshot,prepareAction:()=>{previews++;}});
  const entry=registry.resolve(call('computer_ui_plan',{actions:[
    actions[0],{control:{type:'Button',name:'Unknown',automationId:'forged'},operation:'invoke'}
  ]},'plan-3'));
  assert.ok(entry);
  await assert.rejects(entry.execute(entry.args),/absent from the latest semantic observation/);
  assert.equal(previews,0);
});

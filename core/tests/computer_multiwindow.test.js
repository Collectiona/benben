'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const ACTION=require('../computer_action');
const {createRegistry}=require('../tool_registry');
const {createConfirmedAction}=require('../confirmed_action');
const {runToolAgent}=require('../tool_agent');

const windows=[
  {handle:'A12',pid:42,process:'notes-app',title:'BEN Trial Notes'},
  {handle:'B34',pid:43,process:'calendar-app',title:'BEN Trial Calendar'}
];
const controlsByHandle={
  A12:[{type:'Button',name:'Save Draft',automationId:'save-draft',patterns:['Invoke']}],
  B34:[{type:'Button',name:'Mark Reviewed',automationId:'mark-reviewed',patterns:['Invoke']}]
};
const call=(name,args)=>({type:'function',id:'multiwindow-test',function:{name,arguments:JSON.stringify(args)}});

test('multi-window UIA plan uses fresh opaque references and waits for exact confirmation',async t=>{
  const previous=ACTION.perform;const performed=[];
  t.after(()=>{ACTION.perform=previous;});
  ACTION.perform=async args=>{performed.push(args);return {performed:true,operation:args.operation,control:args.control.name,verified:false};};
  const approval=createConfirmedAction({token:()=> '1234567890abcdef'});
  const observed=[];
  const registry=createRegistry({wantsComputer:true,voice:false,prepareAction:value=>approval.prepare(value),observeDesktop:async(scope,options={})=>{
    observed.push({scope,options});
    if(scope==='windows')return {scope,windows:windows.map(window=>({...window})),truncated:false};
    const target=options.windowHandle?windows.find(window=>window.handle===options.windowHandle):windows[0];
    if(!target)throw Error('target not present');
    return {scope:'controls',windows:[{...target,controls:controlsByHandle[target.handle]}],truncated:false};
  }});

  const inventory=registry.resolve(call('computer_inspect',{scope:'windows'}));
  const found=await inventory.execute(inventory.args);
  assert.equal(found.windows.length,2);
  assert.notEqual(found.windows[0].windowRef,found.windows[1].windowRef);
  assert.doesNotMatch(JSON.stringify(found),/A12|B34|pid/,'Model should receive opaque window refs, not native handles or PIDs.');
  const [first,second]=found.windows.map(window=>window.windowRef);

  for(const windowRef of [first,second]){
    const inspect=registry.resolve(call('computer_inspect',{scope:'controls',windowRef}));
    const snapshot=await inspect.execute(inspect.args);
    assert.equal(snapshot.windowRef,windowRef);
    assert.equal(snapshot.windows[0].controls.length,1);
    assert.doesNotMatch(JSON.stringify(snapshot),/A12|B34|pid/);
  }

  const actions=[
    {windowRef:first,control:{type:'Button',name:'Save Draft',automationId:'save-draft'},operation:'invoke'},
    {windowRef:second,control:{type:'Button',name:'Mark Reviewed',automationId:'mark-reviewed'},operation:'invoke'}
  ];
  const plan=registry.resolve(call('computer_ui_plan',{actions}));
  assert.ok(plan);
  const preview=await plan.execute(plan.args);
  assert.match(preview,/Confirm action 1234567890abcdef/);
  assert.match(preview,/BEN Trial Notes/);
  assert.match(preview,/BEN Trial Calendar/);
  assert.deepEqual(performed,[],'No UI mutation may occur before exact owner confirmation.');
  const result=await approval.handle('Confirm action 1234567890abcdef');
  assert.match(result,/2\/2/);
  assert.deepEqual(performed.map(args=>args.window.handle),['A12','B34']);
  assert.ok(performed.every(args=>args.allowBackground===true));
  assert.ok(observed.some(item=>item.scope==='controls'&&item.options.windowHandle==='A12'));
  assert.ok(observed.some(item=>item.scope==='controls'&&item.options.windowHandle==='B34'));
});

test('multi-window references reject forged or stale targets before inspecting controls',async()=>{
  let visible=true,controlReads=0;
  const registry=createRegistry({wantsComputer:true,voice:false,prepareAction:()=>{throw Error('must not preview');},observeDesktop:async(scope,options={})=>{
    if(scope==='windows')return {scope,windows:visible?windows.map(window=>({...window})):[],truncated:false};
    controlReads++;
    return {scope:'controls',windows:[{...windows[0],controls:controlsByHandle.A12}],truncated:false};
  }});
  const list=registry.resolve(call('computer_inspect',{scope:'windows'}));
  const inventory=await list.execute(list.args);
  const reference=inventory.windows[0].windowRef;
  const forged=registry.resolve(call('computer_inspect',{scope:'controls',windowRef:'ffffffffffffffff'}));
  await assert.rejects(forged.execute(forged.args),/not part of the latest inventory/);
  visible=false;
  const stale=registry.resolve(call('computer_inspect',{scope:'controls',windowRef:reference}));
  await assert.rejects(stale.execute(stale.args),/changed or closed/);
  assert.equal(controlReads,0);
});

test('Agent discovers two windows, grounds controls in each, then previews one confirmed plan',async t=>{
  const previous=ACTION.perform;const performed=[];
  t.after(()=>{ACTION.perform=previous;});
  ACTION.perform=async args=>{performed.push(args.window.handle);return {performed:true,operation:args.operation,control:args.control.name,verified:false};};
  const approval=createConfirmedAction({token:()=> 'abcdef0123456789'});
  let modelTurn=0,refs=[];
  const ctx={voice:false,maxAgentSteps:6,prepareAction:value=>approval.prepare(value),checkAbort:s=>s?.throwIfAborted(),observeDesktop:async(scope,options={})=>{
    if(scope==='windows')return {scope,windows:windows.map(window=>({...window})),truncated:false};
    const target=options.windowHandle?windows.find(window=>window.handle===options.windowHandle):windows[0];
    return {scope:'controls',windows:[{...target,controls:controlsByHandle[target.handle]}],truncated:false};
  },chat:async(messages,options)=>{
    modelTurn++;
    const tools=options.tools.map(item=>item.function.name);
    const lastTool=messages.filter(message=>message.role==='tool').at(-1);
    if(modelTurn===1){assert.ok(tools.includes('computer_inspect'));return {tool_calls:[call('computer_inspect',{scope:'windows'})]};}
    if(modelTurn===2){const snapshot=JSON.parse(lastTool.content);refs=snapshot.windows.map(window=>window.windowRef);return {tool_calls:[call('computer_inspect',{scope:'controls',windowRef:refs[0]})]};}
    if(modelTurn===3)return {tool_calls:[call('computer_inspect',{scope:'controls',windowRef:refs[1]})]};
    assert.ok(tools.includes('computer_ui_plan'));
    return {tool_calls:[call('computer_ui_plan',{actions:[
      {windowRef:refs[0],control:{type:'Button',name:'Save Draft',automationId:'save-draft'},operation:'invoke'},
      {windowRef:refs[1],control:{type:'Button',name:'Mark Reviewed',automationId:'mark-reviewed'},operation:'invoke'}
    ]})]};
  }};
  const answer=await runToolAgent('Click Save Draft in the notes app, then click Mark Reviewed in the calendar app.',[],ctx);
  assert.match(answer,/Confirm action abcdef0123456789/);
  assert.match(answer,/BEN Trial Notes/);assert.match(answer,/BEN Trial Calendar/);
  assert.equal(modelTurn,4);assert.deepEqual(performed,[]);
  const result=await approval.handle('Confirm action abcdef0123456789');
  assert.match(result,/2\/2/);assert.deepEqual(performed,['A12','B34']);
});

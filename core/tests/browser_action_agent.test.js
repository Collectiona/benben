'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runToolAgent } = require('../tool_agent');
const { createConfirmedAction } = require('../confirmed_action');

const call = (name, args, id) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('browser DOM action uses a disposable session and requires exact confirmation', async () => {
  let calls = 0, actions = 0;
  const approval = createConfirmedAction({ token: () => 'abcdef0123456789' });
  const ctx = {
    signal: undefined, checkAbort() {}, maxAgentSteps: 3,
    prepareAction: value => approval.prepare(value),
    webAccess: {
      async openSession(url) { assert.equal(url, 'https://fixture.example/'); return { sessionId: 'synthetic-session', url, title: 'Fixture', accessibility: 'textbox "Filter terms"' }; },
      async sessionSnapshot(id) { assert.equal(id, 'synthetic-session'); return { sessionId: id, url: 'https://fixture.example/', accessibility: 'textbox "Filter terms"' }; },
      async sessionInteract(id, args) { actions++; assert.equal(id, 'synthetic-session'); return { url: 'https://fixture.example/', operation: args.operation, target: args.target }; }
    },
    chat: async (_messages, options) => {
      calls++;
      assert.ok(options.tools.some(t => t.function.name === 'browser_session_open'));
      if (calls === 1) return { tool_calls: [call('browser_session_open', { url: 'https://fixture.example/' }, 'open-1')] };
      assert.ok(options.tools.some(t => t.function.name === 'browser_session_action'));
      return { tool_calls: [call('browser_session_action', { sessionId: 'synthetic-session', operation: 'fill', target: 'Filter terms', text: 'synthetic value' }, 'fill-1')] };
    }
  };
  const preview = await runToolAgent('Fill the Filter terms field on this web page with synthetic value.', [], ctx);
  assert.match(preview, /Confirm action abcdef0123456789/);
  assert.match(preview, /synthetic value/);
  assert.equal(actions, 0);
  assert.equal(await approval.handle('Confirm action abcdef0123456789'), '{"url":"https://fixture.example/","operation":"fill","target":"Filter terms"}');
  assert.equal(actions, 1);
});

test('large browser snapshots are proportionally compacted instead of rejected by the tool-result gate', async () => {
  let calls = 0, snapshots = 0, fetches = 0, toolPayload = '';
  const ctx = {
    signal: undefined, checkAbort() {}, maxAgentSteps: 3,
    webAccess: {
      async snapshot(url) {
        snapshots++;
        return {url, title:'Long public documentation', text:'Relevant page text. '.repeat(1200), accessibility:'heading "API"\nlink "Reference"\n'.repeat(1200)};
      },
      async fetch(url) { fetches++; return {url,title:'Long public documentation',text:'When encoding is omitted, readFile returns a Buffer.'}; }
    },
    chat: async messages => {
      calls++;
      if (calls === 1) return {tool_calls:[call('browser_open',{url:'https://docs.example.test/api'},'large-open-1')]};
      if (calls === 2) {
        toolPayload=messages.find(message=>message.role==='tool'&&message.tool_call_id==='large-open-1')?.content||'';
        const bounded=JSON.parse(toolPayload);
        assert.equal(bounded.url,'https://docs.example.test/api');
        assert.equal(bounded.title,'Long public documentation');
        assert.match(bounded.text,/Relevant page text/);
        assert.match(bounded.accessibility,/heading "API"/);
        assert.match(bounded.text,/Browser content truncated/);
        assert.match(bounded.accessibility,/Browser content truncated/);
        return {tool_calls:[call('web_fetch',{url:'https://docs.example.test/api'},'verify-source-1')]};
      }
      return {content:'When encoding is omitted, readFile returns a Buffer. Source: https://docs.example.test/api'};
    }
  };

  const answer=await runToolAgent('Using Browser Use, open https://docs.example.test/api and inspect the page.',[],ctx);
  assert.equal(snapshots,1);
  assert.equal(fetches,1);
  assert.equal(calls,3);
  assert.ok(toolPayload.length<=12000,`Bounded browser result exceeded gate: ${toolPayload.length}`);
  assert.match(answer,/returns a Buffer/);
  assert.match(answer,/https:\/\/docs\.example\.test\/api/);
});

test('an unavailable browser session is rejected before preview and the agent recovers with a fresh session',async()=>{
  const approval=createConfirmedAction({token:()=> 'fedcba9876543210'});
  let calls=0,opens=0,snapshots=0,actions=0;
  const ctx={signal:undefined,checkAbort(){},maxAgentSteps:4,prepareAction:value=>approval.prepare(value),webAccess:{
    async openSession(url){opens++;return {sessionId:'valid-session',url,title:'Checklist',accessibility:'textbox "Inspector note"'};},
    async sessionSnapshot(id){snapshots++;if(id!=='valid-session')throw new Error('Browser session is unavailable or expired.');return {sessionId:id,url:'https://fixture.example/',accessibility:'textbox "Inspector note"'};},
    async sessionInteract(id,args){actions++;assert.equal(id,'valid-session');return {url:'https://fixture.example/',operation:args.operation,target:args.target};}
  },chat:async(_messages,options)=>{
    calls++;
    if(calls===1)return {tool_calls:[call('browser_session_action',{sessionId:'stale-session',operation:'fill',target:'Inspector note',text:'synthetic note'},'stale-1')]};
    if(calls===2)return {tool_calls:[call('browser_session_open',{url:'https://fixture.example/'},'open-1')]};
    if(calls===3)return {tool_calls:[call('browser_session_snapshot',{sessionId:'valid-session'},'snapshot-1')]};
    assert.ok(options.tools.some(t=>t.function.name==='browser_session_action'));
    return {tool_calls:[call('browser_session_action',{sessionId:'valid-session',operation:'fill',target:'Inspector note',text:'synthetic note'},'fill-1')]};
  }};
  const preview=await runToolAgent('Fill the Inspector note field on this web page with synthetic note.',[],ctx);
  assert.match(preview,/Confirm action fedcba9876543210/);
  assert.equal(actions,0,'The fresh action must still wait for owner confirmation.');
  assert.equal(opens,1);
  assert.ok(snapshots>=2,'Stale id rejected before preview and current id re-observed.');
  assert.equal(await approval.handle('Confirm action fedcba9876543210'),'{"url":"https://fixture.example/","operation":"fill","target":"Inspector note"}');
  assert.equal(actions,1);
});

test('a prose-only fake action preview is rejected and cannot create confirmation state',async()=>{
  const {createConfirmedAction}=require('../confirmed_action');
  const approval=createConfirmedAction({token:()=> '0011223344556677'});
  let calls=0;
  const ctx={signal:undefined,checkAbort(){},maxAgentSteps:2,prepareAction:payload=>approval.prepare(payload),webAccess:{},chat:async()=>{calls++;return {content:'Action pending: browser_session_action. Confirm action 0011223344556677'};}};
  const answer=await runToolAgent('Could you click Apply on the browser page?',[{role:'user',content:'An earlier browser step completed.'},{role:'assistant',content:'The filled value is visible.'}],ctx);
  assert.match(answer,/chưa thực hiện/i);
  assert.equal(calls,2,'One bounded context-preserving tool retry is allowed.');
  assert.equal(await approval.handle('Confirm action 0011223344556677'),'Không có thao tác hợp lệ đang chờ xác nhận.');
});

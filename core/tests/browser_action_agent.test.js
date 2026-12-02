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

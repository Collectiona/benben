'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runToolAgent } = require('../tool_agent');
const { createConfirmedAction } = require('../confirmed_action');
const ACTION = require('../computer_action');

const window = { handle: 'A12', pid: 42, process: 'synthetic-app', title: 'Synthetic dialog' };
const control = { type: 'Button', name: 'Continue', automationId: 'continue' };
const snapshot = { scope: 'controls', windows: [{ ...window, controls: [{ ...control, patterns: ['Invoke'] }] }], truncated: false };
const call = (name, args, id) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('unseen computer action uses fresh semantic inspection and waits for exact owner confirmation', async t => {
  const oldPerform = ACTION.perform;
  t.after(() => { ACTION.perform = oldPerform; });
  let executions = 0, reads = 0, calls = 0;
  ACTION.perform = async args => { executions++; return { performed: true, operation: args.operation, control: args.control.name, verified: false }; };
  const approval = createConfirmedAction({ token: () => '1234567890abcdef' });
  const ctx = {
    wantsComputer: true, voice: false, signal: undefined,
    checkAbort() {}, maxAgentSteps: 3,
    observeDesktop: async scope => { reads++; assert.equal(scope, 'controls'); return snapshot; },
    prepareAction: value => approval.prepare(value),
    chat: async (messages, options) => {
      calls++;
      assert.ok(options.tools.some(t => t.function.name === 'computer_inspect'));
      if (calls === 1) return { tool_calls: [call('computer_inspect', { scope: 'controls' }, 'read-1')] };
      assert.ok(options.tools.some(t => t.function.name === 'computer_ui_action'));
      return { tool_calls: [call('computer_ui_action', { control, operation: 'invoke' }, 'action-1')] };
    }
  };
  const preview = await runToolAgent('Click the Continue button in the current desktop window.', [], ctx);
  assert.match(preview, /Confirm action 1234567890abcdef/);
  assert.match(preview, /Synthetic dialog/);
  assert.equal(reads, 1);
  assert.equal(executions, 0);
  assert.equal(await approval.handle('Confirm action 1234567890abcdef'), 'Điều khiển “Continue” đã nhận InvokePattern. Hiệu ứng tiếp theo trong ứng dụng chưa được xác minh.');
  assert.equal(executions, 1);
});

test('a rejected model action adapts by inspecting fresh UI state before proposing a grounded action', async t => {
  const oldPerform = ACTION.perform;
  t.after(() => { ACTION.perform = oldPerform; });
  let executions = 0, reads = 0, calls = 0;
  ACTION.perform = async args => { executions++; return { performed: true, operation: args.operation, control: args.control.name, verified: false }; };
  const approval = createConfirmedAction({ token: () => '1122334455667788' });
  const ctx = {
    wantsComputer: true, voice: false, signal: undefined, checkAbort() {}, maxAgentSteps: 4,
    observeDesktop: async () => { reads++; return snapshot; },
    prepareAction: payload => approval.prepare(payload),
    chat: async (messages, options) => {
      calls++;
      if (calls === 1) return { tool_calls: [call('computer_ui_action', { operation: 'invoke' }, 'bad-action')] };
      if (calls === 2) {
        const tool = messages.find(m => m.role === 'tool');
        assert.match(tool.content, /Rejected before execution/);
        assert.match(messages.at(-1).content, /scope="controls"/);
        return { tool_calls: [call('computer_inspect', { scope: 'controls' }, 'fresh-read')] };
      }
      assert.ok(options.tools.some(t => t.function.name === 'computer_ui_action'));
      return { tool_calls: [call('computer_ui_action', { control, operation: 'invoke' }, 'replanned-action')] };
    }
  };
  const preview = await runToolAgent('Open the Continue button in the current desktop window.', [], ctx);
  assert.match(preview, /Confirm action 1122334455667788/);
  assert.equal(reads, 1);
  assert.equal(executions, 0);
  assert.equal(await approval.handle('Confirm action 1122334455667788'), 'Điều khiển “Continue” đã nhận InvokePattern. Hiệu ứng tiếp theo trong ứng dụng chưa được xác minh.');
  assert.equal(executions, 1);
});

test('computer tools are omitted for general conversation or voice', async () => {
  const { createRegistry } = require('../tool_registry');
  const noComputer = createRegistry({ wantsComputer: false, voice: false, observeDesktop: async () => snapshot, prepareAction() {} });
  assert.equal(noComputer.tools.some(t => t.function.name.startsWith('computer_')), false);
  const voice = createRegistry({ wantsComputer: true, voice: true, observeDesktop: async () => snapshot, prepareAction() {} });
  assert.equal(voice.tools.some(t => t.function.name.startsWith('computer_')), false);
});

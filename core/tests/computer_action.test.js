'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { perform, validateArgs, SCRIPT } = require('../computer_action');
const { createConfirmedAction } = require('../confirmed_action');

const args = {
  window: { handle: 'A12', pid: 42, process: 'synthetic-app', title: 'Test window' },
  control: { type: 'Button', name: 'Continue', automationId: 'continue' },
  operation: 'invoke'
};

test('UIA action arguments must target one bounded semantic control and known operation', () => {
  assert.deepEqual(validateArgs(args), args);
  for (const bad of [
    { ...args, window: { ...args.window, handle: '0x12; malicious' } },
    { ...args, control: { ...args.control, name: '' } },
    { ...args, operation: 'powershell' },
    { ...args, control: { ...args.control, extra: 'value' } }
  ]) assert.throws(() => validateArgs(bad));
  assert.match(SCRIPT, /FromBase64String/);
  assert.match(SCRIPT, /GetForegroundWindow/);
  assert.match(SCRIPT, /IsOffscreen/);
  assert.match(SCRIPT, /TryGetCurrentPattern/);
  assert.doesNotMatch(SCRIPT, /SendInput|SendKeys|Start-Process|Invoke-Expression/);
});

test('UIA executor uses fixed PowerShell, bounded runtime, no shell and validates result', async () => {
  let observed;
  const run = (exe, argv, options, callback) => {
    observed = { exe, argv, options };
    const script = Buffer.from(argv.at(-1), 'base64').toString('utf16le');
    const payload = script.match(/FromBase64String\('([^']+)'\)/)[1];
    assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64').toString('utf8')), args);
    callback(null, JSON.stringify({ performed: true, operation: 'invoke', control: 'Continue', verified: false }));
  };
  const result = await perform(args, { run, platform: 'win32' });
  assert.equal(result.performed, true);
  assert.equal(result.verified, false);
  assert.match(observed.exe, /powershell\.exe$/i);
  assert.deepEqual(observed.argv.slice(0, 3), ['-NoLogo', '-NoProfile', '-NonInteractive']);
  assert.equal(observed.options.shell, false);
  assert.equal(observed.options.windowsHide, true);
  assert.equal(observed.options.timeout, 8000);
  assert.equal(observed.options.maxBuffer, 32768);
});

test('background UIA action is explicit and still revalidates the exact native window',async()=>{
  let payload;
  const background={...args,allowBackground:true};
  await perform(background,{run:(_,argv,__,callback)=>{
    const script=Buffer.from(argv.at(-1),'base64').toString('utf16le');
    payload=JSON.parse(Buffer.from(script.match(/FromBase64String\('([^']+)'\)/)[1],'base64').toString('utf8'));
    callback(null,JSON.stringify({performed:true,operation:'invoke',control:'Continue',verified:false}));
  },platform:'win32'});
  assert.equal(payload.allowBackground,true);
  assert.match(SCRIPT,/IsWindow\(h\)/);
  assert.match(SCRIPT,/IsWindowVisible\(h\)/);
  assert.match(SCRIPT,/GetWindowThreadProcessId\(h,out actualPid\)/);
  assert.match(SCRIPT,/GetWindowText\(h,text,text.Capacity\)/);
  assert.match(SCRIPT,/\(!allowBackground&&h!=GetForegroundWindow\(\)\)/);
  assert.throws(()=>validateArgs({...background,allowBackground:'yes'}));
});

test('UIA executor fails closed on unsupported platform, abort and malformed output', async () => {
  await assert.rejects(perform(args, { platform: 'linux' }), /Windows only/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(perform(args, { platform: 'win32', signal: controller.signal }));
  await assert.rejects(perform(args, { platform: 'win32', run: (_, __, ___, cb) => cb(null, '{}') }), /Invalid action result/);
});

test('desktop action preview does not execute until exact, fresh chat confirmation', async () => {
  let now = 1, calls = 0;
  const gate = createConfirmedAction({ clock: () => now, token: () => '0123456789abcdef' });
  const preview = gate.prepare({ tool: 'computer_ui_action', args, execute: async () => { calls++; return 'performed'; } });
  assert.match(preview, /computer_ui_action/);
  assert.match(preview, /Confirm action 0123456789abcdef/);
  assert.equal(calls, 0);
  assert.match(await gate.handle('Confirm action 0123456789abcdef', { voice: true }), /Chat/);
  assert.equal(calls, 0);
  assert.equal(await gate.handle('Confirm action 0123456789abcdef'), 'performed');
  assert.equal(calls, 1);
  assert.match(await gate.handle('Confirm action 0123456789abcdef'), /hợp lệ/);
});

test('desktop action confirmation can be cancelled or expires', async () => {
  let now = 10, calls = 0;
  const gate = createConfirmedAction({ clock: () => now, token: () => 'fedcba9876543210' });
  gate.prepare({ tool: 'computer_ui_action', args, execute: async () => { calls++; } });
  assert.match(await gate.handle('Cancel action fedcba9876543210'), /hủy/);
  gate.prepare({ tool: 'computer_ui_action', args, execute: async () => { calls++; } });
  now += 300001;
  assert.match(await gate.handle('Confirm action fedcba9876543210'), /hợp lệ/);
  assert.equal(calls, 0);
});

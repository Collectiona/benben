'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { createConfig } = require('../config/runtime');
const { createLocalModelAdapter } = require('../adapters/local_model');
const observer = require('../plugins/computer_awareness');
const { createConfirmedAction } = require('../core/confirmed_action');
const { runToolAgent } = require('../core/tool_agent');

(async () => {
  const root = path.resolve(__dirname, '..');
  const config = createConfig(root);
  assert.equal(config.model, 'qwen3-4b', 'This live smoke must keep the Qwen3-4B baseline.');
  const before = await observer.observe('controls');
  assert.equal(before.windows.length, 1, 'Expected one foreground test window.');
  assert.equal(before.windows[0].process.toLowerCase(), 'notepad');
  assert.equal(before.windows[0].title, 'Untitled - Notepad');
  const addTab = before.windows[0].controls.filter(c => c.type === 'Button' && c.name === 'Add New Tab' && c.patterns.includes('Invoke'));
  assert.equal(addTab.length, 1, 'Expected exactly one semantic Add New Tab control.');

  const adapter = createLocalModelAdapter(config);
  const approvals = createConfirmedAction();
  let modelCalls = 0;
  const modelLatencyMs = [];
  const gpuSamples = [];
  const sampleGpu = () => { try { const row = execFileSync('nvidia-smi', ['--query-gpu=memory.used,utilization.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 1500 }).trim().split(','); gpuSamples.push({ vramMiB: Number(row[0]), gpuPercent: Number(row[1]) }); } catch {} };
  sampleGpu();
  const sampleTimer = setInterval(sampleGpu, 1000);
  sampleTimer.unref();
  const started = performance.now();
  const freeRamBefore = os.freemem();
  const processRssBefore = process.memoryUsage().rss;
  const answer = await runToolAgent(
    'Open a new blank tab in the current Notepad window. Prepare one action and wait for my confirmation. After it is created, verify how many tabs are visible.',
    [],
    {
      signal: undefined,
      voice: false,
      maxTokens: 512,
      maxAgentSteps: 4,
      modelCapabilities: config.modelCapabilities,
      checkAbort(signal) { if (signal?.aborted) throw signal.reason || new Error('Aborted'); },
      chat: async (messages, options) => { modelCalls++; const tick = performance.now(); try { return await adapter.chat(messages, { ...options, temperature: 0.1, signal: options.signal }); } finally { modelLatencyMs.push(Math.round(performance.now() - tick)); } },
      observeDesktop: scope => observer.observe(scope),
      prepareAction: payload => approvals.prepare(payload)
    }
  );

  const id = answer.match(/Confirm action ([a-f0-9]{16})/i)?.[1];
  assert.ok(id, `Model did not prepare a confirmed UIA action: ${answer}`);
  assert.match(answer, /computer_ui_action/);
  const previewText = answer.slice(answer.indexOf('\n{') + 1, answer.lastIndexOf('\nConfirm action ' + id));
  const preview = JSON.parse(previewText);
  assert.equal(preview.window.process.toLowerCase(), 'notepad');
  assert.equal(preview.window.title, 'Untitled - Notepad');
  assert.deepEqual(preview.control, addTab[0] && { type: addTab[0].type, name: addTab[0].name, automationId: addTab[0].automationId });
  assert.equal(preview.operation, 'invoke');

  const result = await approvals.handle('Confirm action ' + id);
  assert.match(result, /InvokePattern/);
  const after = await observer.observe('controls');
  const tabItems = after.windows[0].controls.filter(c => c.type === 'TabItem');
  assert.ok(tabItems.length >= 2, 'Expected the new blank tab to be visible in the fresh UIA snapshot.');
  sampleGpu();
  console.log(JSON.stringify({ pass: true, model: config.model, action: 'UIA InvokePattern', target: preview.control.name, confirmed: true, observedTabItemsBefore: before.windows[0].controls.filter(c => c.type === 'TabItem').length, observedTabItemsAfter: tabItems.length, metrics: { elapsedMs: Math.round(performance.now() - started), modelCalls, modelLatencyMs, ramTotalMiB: Math.round(os.totalmem() / 1048576), ramFreeBeforeMiB: Math.round(freeRamBefore / 1048576), ramFreeAfterMiB: Math.round(os.freemem() / 1048576), processRssBeforeMiB: Math.round(processRssBefore / 1048576), processRssAfterMiB: Math.round(process.memoryUsage().rss / 1048576), sampledMaxVramMiB: gpuSamples.length ? Math.max(...gpuSamples.map(x => x.vramMiB)) : null, sampledMaxGpuPercent: gpuSamples.length ? Math.max(...gpuSamples.map(x => x.gpuPercent)) : null, gpuSampleCount: gpuSamples.length } }));
  clearInterval(sampleTimer);
})().catch(error => { console.error('LIVE_COMPUTER_ACTION_FAIL', error.stack || error); process.exitCode = 1; });

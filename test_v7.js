'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname,'jarvis_v7.js'),'utf8');
const tests = [
 ['SDK Agent', /await model\.act\(prompt, agentTools/],
 ['MCP tools listing', /function listMcpTools\(/],
 ['Persistent history', /function saveHistory\(history\)/],
 ['Load history', /function readHistory\(\)/],
 ['Atomic history write', /fs\.renameSync\(temp, HISTORY_PATH\)/],
 ['Tool cache', /function toolCallCache\(\)/],
 ['Memory path protection', /Agent không được ghi trực tiếp vào memory/],
 ['Unknown slash command', /Lệnh không hợp lệ/],
 ['Performance log', /\[PERF\]/],
 ['Memory manager', /async function handleExplicitWrite\(/],
 ['Memory retrieval', /async function answerFromMemory\(/],
];
for(const [label,pattern] of tests) {assert.match(src,pattern,label); console.log('[PASS]',label);}
console.log(`[PASS] ${tests.length} static checks. Live integration still requires LM Studio.`);

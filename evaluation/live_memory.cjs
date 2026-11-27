'use strict';
// Synthetic evidence only; no production memory reads/writes.
const assert=require('node:assert/strict');
const {answerFromMemory}=require('../jarvis_v7');
(async()=>{
 const hits=[{file:'projects.md',line:1,text:'Du an thu nghiem Polaris co ma dinh danh ZEBRA-482.'}];
 const a=await answerFromMemory('Mã định danh dự án Polaris là gì?',hits,[],false,null,AbortSignal.timeout(60000));
 assert.match(a,/ZEBRA-482/i);assert.match(a,/projects\.md/);
 const b=await answerFromMemory('Mã định danh dự án khác là gì?',[],[],false,null,AbortSignal.timeout(60000));
 assert.match(b,/chưa tìm thấy/i);
 console.log('PASS synthetic memory answer and missing evidence (retrieval not benchmarked)');
})().catch(e=>{console.error('FAIL live memory:',e.message);process.exitCode=1;});

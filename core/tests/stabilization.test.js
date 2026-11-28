'use strict';
const {test,mock}=require('node:test');
const assert=require('node:assert/strict');
const Bridge=require('../bridge');
test('bridge forwards allowlisted logs only',()=>{const b=new Bridge();const seen=[];const m=mock.method(console,'log',x=>seen.push(x));try{b.handleLine('[COMPUTER EXECUTE] open_note');b.handleLine('[WINDOW FOCUS] notepad.exe OK');b.handleLine('private unrelated text');assert.deepEqual(seen,['[COMPUTER EXECUTE] open_note','[WINDOW FOCUS] notepad.exe OK']);}finally{m.mock.restore();}});

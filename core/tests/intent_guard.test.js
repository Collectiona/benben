'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {prohibitedIntent}=require('../tool_agent');
test('Vietnamese use, stop and negation remain distinct',()=>{
 for(const input of ['Dùng demo_add','Dùng demo_add','Use demo_add']) assert.equal(prohibitedIntent(input),false,input);
 for(const input of ['Đừng mở Notepad','Dừng lại','Không cần mở Notepad','Notepad dùng để làm gì?','Do not open Paint','dung mo Notepad','khong can mo Notepad']) assert.equal(prohibitedIntent(input),true,input);
});

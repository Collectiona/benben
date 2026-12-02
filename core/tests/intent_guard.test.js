'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {prohibitedIntent}=require('../tool_agent');
test('Vietnamese use, stop and negation remain distinct',()=>{
 for(const input of ['Dùng demo_add','Dùng demo_add','Use demo_add']) assert.equal(prohibitedIntent(input),false,input);
 for(const input of ['Đừng mở Notepad','Dừng lại','Không cần mở Notepad','Notepad dùng để làm gì?','Do not open Paint','dung mo Notepad','khong can mo Notepad']) assert.equal(prohibitedIntent(input),true,input);
});
test('informational phrasing inside an explicit action does not suppress the action, while standalone questions remain non-actions',()=>{
 for(const input of [
  'Open the public page and verify what is shown.',
  'Using Browser Use, open the page and tell me what is displayed.',
  'Could you open the page and verify what does the status show?'
 ]) assert.equal(prohibitedIntent(input),false,input);
 for(const input of [
  'What is Browser Use?',
  'What does this tool do?',
  'Notepad dùng để làm gì?',
  'Do not open the page; what is displayed?'
 ]) assert.equal(prohibitedIntent(input),true,input);
});

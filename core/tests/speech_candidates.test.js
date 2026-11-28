'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCandidateIndex,similarity}=require('../speech_candidates');
test('character index recovers split and misspelled words from supplied vocabulary',()=>{
 const idx=createCandidateIndex(['benchmark','bookmark','denmark','banana','microphone']);
 assert.equal(idx.find('ben mark')[0].text,'benchmark');
 assert.equal(idx.find('microfone')[0].text,'microphone');
 assert.equal(idx.find('den mark')[0].text,'denmark');
});
test('unrelated words do not become valid candidates',()=>{
 assert.ok(similarity('ben mark','hành động')<.55);
 assert.deepEqual(createCandidateIndex(['banana']).find('zzzzzz'),[]);
});

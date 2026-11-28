'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSpeechFeedback}=require('../speech_feedback');
const offer=f=>f.offer('Giải thích ben mách là gì?',{heard:'ben mách',choices:['Benchmark','Ben Match']});
test('numbered confirmation restores original command exactly',()=>{
 const f=createSpeechFeedback();assert.match(offer(f),/Benchmark hay Ben Match/);
 assert.deepEqual(f.take('cái đầu tiên ấy',true),{command:'Giải thích Benchmark là gì?',record:{heard:'ben mách',correct:'Benchmark',confirmed:true}});
 assert.equal(f.take('1',true),null);
});
test('reject and unrelated turns never confirm',()=>{
 const f=createSpeechFeedback();offer(f);assert.match(f.take('không cái nào',true).reply,/chưa lưu/);
 offer(f);assert.equal(f.take('hôm nay trời đẹp',true),null);assert.equal(f.take('1',true),null);
});
test('expired offers and invalid numbers cannot learn',()=>{
 let now=0;const f=createSpeechFeedback({clock:()=>now,ttl:10});offer(f);assert.match(f.take('3',true).reply,/không hợp lệ/);
 now=11;assert.equal(f.take('1',true),null);
});
test('model cannot propose replacement of text absent from the request',()=>{
 const f=createSpeechFeedback();f.offer('hello',{heard:'missing',choices:['a','b']});assert.equal(f.take('1',true),null);
});
test('chat needs explicit choice and cannot accidentally select by number',()=>{
 const f=createSpeechFeedback();offer(f);assert.equal(f.take('1',false),null);
 offer(f);assert.equal(f.take('chọn 2',false).record.correct,'Ben Match');
});

test('voice can confirm by speaking the exact offered term',()=>{
 const f=createSpeechFeedback();offer(f);assert.equal(f.take('Benchmark',true).record.correct,'Benchmark');
});

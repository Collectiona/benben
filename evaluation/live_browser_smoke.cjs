'use strict';
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {chromium}=require('playwright-core');
const {createWebAccess}=require('../core/web_access');

const pages={
 '/': '<!doctype html><html lang="en"><head><title>Fixture home</title></head><body><main><h1>Fixture home</h1><a href="https://fixture.example/next">Read next page</a></main></body></html>',
 '/next': '<!doctype html><html lang="en"><head><title>Fixture next</title></head><body><main><h1>Second page</h1><p>Verified fixture content.</p></main></body></html>',
 '/interaction': '<!doctype html><html lang="en"><head><title>Interaction fixture</title></head><body><main><label>Filter terms <input id="query" aria-label="Filter terms" type="text"></label><button type="button" aria-label="Apply filter" onclick="document.getElementById(&quot;result&quot;).textContent=&quot;Applied: &quot;+document.getElementById(&quot;query&quot;).value">Apply</button><output id="result">Not applied</output><form><button type="submit" aria-label="Send form">Send</button></form></main></body></html>'
};
const access=createWebAccess({chromium,searchTemplate:'https://fixture.example/?q={query}',lookup:async()=>[{address:'93.184.216.34',family:4}],idleMs:1,
 request:async url=>({status:200,headers:{'content-type':'text/html; charset=utf-8'},body:Buffer.from(pages[new URL(url).pathname]||pages['/']),url})
});
(async()=>{
 const start=performance.now();
 try{
  const first=await access.snapshot('https://fixture.example/');
  assert.equal(first.title,'Fixture home');assert.match(first.text,/Fixture home/);assert.match(first.accessibility,/Read next page/);
  const second=await access.followLink('https://fixture.example/','Read next page');
  assert.equal(second.url,'https://fixture.example/next');assert.match(second.text,/Verified fixture content/);
  const session=await access.openSession('https://fixture.example/interaction');
  await access.sessionInteract(session.sessionId,{operation:'fill',target:'Filter terms',text:'unseen amber marker'});
  const acted=await access.sessionInteract(session.sessionId,{operation:'click',target:'Apply filter'});
  assert.match(acted.text,/Applied: unseen amber marker/);
  await assert.rejects(access.sessionInteract(session.sessionId,{operation:'click',target:'Send form'}),/submission/);
  await access.closeSession(session.sessionId);
  console.log(JSON.stringify({pass:true,browser:'Edge via Playwright Core',semanticSnapshot:true,semanticLinkFollow:true,semanticFill:true,semanticClick:true,formSubmitBlocked:true,elapsedMs:Math.round(performance.now()-start)}));
 }finally{await access.close();}
})().catch(error=>{console.error('LIVE_BROWSER_SMOKE_FAIL',error.stack||error);process.exitCode=1;});

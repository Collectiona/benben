'use strict';
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {chromium}=require('playwright-core');
const {createWebAccess}=require('../core/web_access');

const pages={
 '/': '<!doctype html><html lang="en"><head><title>Fixture home</title></head><body><main><h1>Fixture home</h1><a href="https://fixture.example/next">Read next page</a></main></body></html>',
 '/next': '<!doctype html><html lang="en"><head><title>Fixture next</title></head><body><main><h1>Second page</h1><p>Verified fixture content.</p></main></body></html>'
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
  console.log(JSON.stringify({pass:true,browser:'Edge via Playwright Core',semanticSnapshot:true,semanticLinkFollow:true,elapsedMs:Math.round(performance.now()-start)}));
 }finally{await access.close();}
})().catch(error=>{console.error('LIVE_BROWSER_SMOKE_FAIL',error.stack||error);process.exitCode=1;});

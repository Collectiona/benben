'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');
const ORIGIN='http://127.0.0.1:3876';
function post(headers,body=''){
 return new Promise((resolve,reject)=>{
  const url=new URL('/api/media-stream?question=Describe%20the%20media',ORIGIN);
  const req=http.request(url,{method:'POST',headers},res=>{let data='';res.setEncoding('utf8');res.on('data',part=>data+=part);res.on('end',()=>resolve({status:res.statusCode,body:data}));});
  req.on('error',reject);req.end(body);
 });
}
(async()=>{
 const unsupported=await post({'Origin':ORIGIN,'Content-Type':'application/octet-stream'},'x');assert.equal(unsupported.status,415);
 const crossOrigin=await post({'Origin':'http://example.invalid','Content-Type':'image/png'},'x');assert.equal(crossOrigin.status,403);
 const empty=await post({'Origin':ORIGIN,'Content-Type':'image/png'});assert.equal(empty.status,400);
 const invalidQuestion=await new Promise((resolve,reject)=>{
  const req=http.request(new URL('/api/media-stream?question=',ORIGIN),{method:'POST',headers:{Origin:ORIGIN,'Content-Type':'image/png'}},res=>{let data='';res.on('data',x=>data+=x);res.on('end',()=>resolve({status:res.statusCode,body:data}));});req.on('error',reject);req.end('x');
 });assert.equal(invalidQuestion.status,400);
 const status=await(await fetch(ORIGIN+'/api/status')).json();assert.equal(status.connected,true);
 console.log(JSON.stringify({pass:true,cases:{unsupportedMime:unsupported.status,crossOrigin:crossOrigin.status,emptyUpload:empty.status,invalidQuestion:invalidQuestion.status},coreConnected:status.connected,network:'loopback only'}));
})().catch(error=>{console.error('MEDIA_INGRESS_GUARD_FAIL',error.stack||error);process.exitCode=1;});

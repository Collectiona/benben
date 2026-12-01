'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {privateAddress,validatePublicUrl,requestPublic}=require('../web_access');

test('web access rejects loopback, private, link-local, reserved and mapped private addresses',()=>{
 for(const ip of ['0.0.0.0','10.2.3.4','100.64.0.1','127.0.0.1','169.254.1.1','172.16.1.1','192.0.2.1','192.168.1.2','198.18.0.1','203.0.113.1','224.0.0.1','::','::1','fc00::1','fd12::1','fe80::1','::ffff:127.0.0.1','::ffff:7f00:1','2001:db8::1'])assert.equal(privateAddress(ip),true,ip);
 for(const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111'])assert.equal(privateAddress(ip),false,ip);
});

test('URL policy rejects local names, private DNS answers, unsupported schemes and credentials',async()=>{
 const publicLookup=async()=>[{address:'93.184.216.34',family:4}];
 await assert.rejects(validatePublicUrl('http://localhost/',{lookup:publicLookup}),/nội bộ/);
 await assert.rejects(validatePublicUrl('http://127.0.0.1/',{lookup:publicLookup}),/nội bộ/);
 await assert.rejects(validatePublicUrl('https://attacker.example/',{lookup:async()=>[{address:'93.184.216.34',family:4},{address:'10.0.0.4',family:4}]}),/nội bộ/);
 await assert.rejects(validatePublicUrl('file:///c:/secret',{lookup:publicLookup}),/HTTP/);
 await assert.rejects(validatePublicUrl('https://user:pass@example.com/',{lookup:publicLookup}),/HTTP/);
 assert.equal((await validatePublicUrl('https://example.com/article',{lookup:publicLookup})).hostname,'example.com');
});

test('HTTP client blocks local destinations before opening a socket',async()=>{
 let lookedUp=0;
 await assert.rejects(requestPublic('http://127.0.0.1:80/',{lookup:async()=>{lookedUp++;return [{address:'127.0.0.1',family:4}];}}),/nội bộ/);
 assert.equal(lookedUp,0);
});

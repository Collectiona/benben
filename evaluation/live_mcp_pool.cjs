'use strict';
const assert=require('node:assert/strict');const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const {createMcpPool,sdkConnector}=require('../core/mcp_pool');const {createRegistry}=require('../core/tool_registry');
const {createConfig}=require('../config/runtime');const {createLocalModelAdapter}=require('../adapters/local_model');const {runToolAgent}=require('../core/tool_agent');
const schema={type:'object',properties:{key:{type:'string'}},required:['key'],additionalProperties:false};
const config=(id,description)=>({id,enabled:true,command:process.execPath,args:[path.join(__dirname,'mcp_fixture.cjs'),id],tools:[{name:'lookup',description,schema,readOnly:true}]});
(async()=>{const pool=createMcpPool({connect:sdkConnector(Client,StdioClientTransport),log:console.log});try{
 assert.equal(await pool.start({servers:[config('index','Read the index with key start to find the next key.'),config('value','Read the value for the key returned by the index.')]}),2);
 const signal=AbortSignal.timeout(60000);const actual=[];const capabilities=pool.capabilities().map(t=>({...t,execute:async(args,s)=>{const r=await t.execute(args,s);actual.push([t.name,args.key]);return r;}}));
 const adapter=createLocalModelAdapter(createConfig(path.resolve(__dirname,'..')));
 const result=await runToolAgent('Đọc index__lookup với key start, sau đó đọc value__lookup với key nhận được. Trả về giá trị.',[],{chat:adapter.chat,signal,checkAbort:s=>s?.throwIfAborted(),extraMcpCapabilities:capabilities});
 assert.deepEqual(actual,[['index__lookup','start'],['value__lookup','blue42']]);assert.match(result,/ORANGE731/);console.log('PASS multi-server MCP: real stdio and model, two independent servers');
 }finally{await pool.close();}})().catch(e=>{console.error('FAIL multi-server MCP:',e.message);process.exitCode=1;});

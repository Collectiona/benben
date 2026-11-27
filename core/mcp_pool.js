'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {validateSchema,validateValue}=require('./plugin_loader');
const ID=/^[a-z][a-z0-9_]{0,23}$/;
const TOOL=/^[a-z][a-z0-9_]{0,37}$/;
function validateConfig(config) {
    if (!Array.isArray(config?.servers)||config.servers.length>8) throw Error('Invalid MCP servers');
    const ids=new Set();
    for (const s of config.servers) {
        if (!ID.test(s?.id||'')||ids.has(s.id)||typeof s.enabled!=='boolean') throw Error('Invalid MCP server ID');
        ids.add(s.id);
        if (!s.enabled) continue;
        if (typeof s.command!=='string'||!s.command||!Array.isArray(s.args)||!s.args.every(a=>typeof a==='string')||!Array.isArray(s.tools)||s.tools.length>16) throw Error('Invalid MCP server settings');
        const names=new Set();
        for (const t of s.tools) {
            if (!TOOL.test(t?.name||'')||names.has(t.name)||t.readOnly!==true||typeof t.description!=='string'||!t.description.trim()||t.schema?.type!=='object') throw Error('Invalid MCP tool approval');
            names.add(t.name);validateSchema(t.schema);
        }
    }
    return config.servers.filter(s=>s.enabled);
}
function createMcpPool({connect,log=()=>{}}) {
    const connections=new Map();let entries=[];
    async function close() {
        const clients=[...connections.values()];connections.clear();entries=[];
        await Promise.allSettled(clients.map(c=>c.close()));
    }
    async function start(config) {
        const servers=validateConfig(config);await close();
        const groups=await Promise.all(servers.map(async s=>{
            let client;
            try {
                client=await connect(s);
                const discovered=await client.list();
                if (!Array.isArray(discovered)) throw Error('Invalid discovery');
                const approved=[];
                for (const t of s.tools) {
                    const matches=discovered.filter(d=>d.name===t.name);
                    if(matches.length!==1||!isDeepStrictEqual(matches[0].inputSchema,t.schema)) {log('[MCP POOL] '+s.id+' rejected schema '+t.name);continue;}
                    const name=s.id+'__'+t.name;
                    approved.push({name,description:t.description,schema:t.schema,readOnly:true,async execute(args,signal){
                        signal?.throwIfAborted();
                        if(connections.get(s.id)!==client||!validateValue(args,t.schema)) throw Error('MCP call not permitted');
                        const result=await client.call(t.name,args,signal);
                        signal?.throwIfAborted();
                        if(result?.isError||!Array.isArray(result?.content)||!result.content.every(c=>c.type==='text'&&typeof c.text==='string')) throw Error('MCP tool failed or returned unsupported content');
                        const text=result.content.map(c=>c.text).join('\n');
                        if(!text||text.length>12000) throw Error('MCP result exceeds limit or empty');
                        return text;
                    }});
                }
                connections.set(s.id,client);log('[MCP POOL] '+s.id+' ready '+approved.length);return approved;
            }catch(e){if(client) await Promise.resolve().then(()=>client.close()).catch(()=>{});log('[MCP POOL] '+s.id+' unavailable');return [];}
        }));
        entries=groups.flat();return entries.length;
    }
    return {start,close,capabilities:()=>entries.slice()};
}
function readConfig(root){const file=path.join(root,'config','mcp_servers.json');return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{servers:[]};}
function sdkConnector(Client,StdioClientTransport){return async s=>{
    const client=new Client({name:'jarvis-extra-'+s.id,version:'1.0.0'});
    const transport=new StdioClientTransport({command:s.command,args:s.args,stderr:'inherit'});
    try{await client.connect(transport,{timeout:10000});}catch(e){await client.close().catch(()=>{});throw e;}
    return {list:async()=> (await client.listTools(undefined,{timeout:10000})).tools,call:(name,args,signal)=>client.callTool({name,arguments:args},undefined,{timeout:15000,signal}),close:()=>client.close()};
};}
module.exports={createMcpPool,validateConfig,readConfig,sdkConnector};

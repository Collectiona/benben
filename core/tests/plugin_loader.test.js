'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {loadPlugins,validateDefinition}=require('../plugin_loader');
const crypto=require('node:crypto');
test('new configured plugin executes through unchanged core',async()=>{
 const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'plugin-integration-'));
 const originalRoot=path.resolve(__dirname,'../..');
 for(const dir of ['core','plugins','config']) {fs.mkdirSync(path.join(sandbox,dir));for(const f of fs.readdirSync(path.join(originalRoot,dir),{withFileTypes:true})) if(f.isFile() && /\.(js|json)$/.test(f.name)) fs.copyFileSync(path.join(originalRoot,dir,f.name),path.join(sandbox,dir,f.name));}
 const manifest=path.join(sandbox,'config/plugins.json'),plugin=path.join(sandbox,'plugins/evaluator_demo.js');
 const {createRegistry}=require(path.join(sandbox,'core/tool_registry.js'));
 const {runToolAgent}=require(path.join(sandbox,'core/tool_agent.js'));
 const files=['plugin_loader.js','tool_registry.js','tool_agent.js'].map(n=>path.join(sandbox,'core',n));
 const hashes=()=>files.map(f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
 const before=hashes(), original=fs.readFileSync(manifest);
 assert.equal(fs.existsSync(plugin),false);
 try {
 fs.writeFileSync(plugin,"module.exports=({add,definition})=>{add(definition('demo_echo','Echo test',{text:{type:'string'}}),async a=>'DEMO: '+a.text);};",{flag:'wx'});
 fs.writeFileSync(manifest,JSON.stringify({enabled:[...JSON.parse(original).enabled,'evaluator_demo']}));
 const ctx={checkAbort(){},chat:async(_,opts)=>{assert.ok(opts.tools.some(t=>t.function.name==='demo_echo'));return {tool_calls:[{function:{name:'demo_echo',arguments:'{\"text\":\"hello\"}'}}]};}};
 assert.equal(await runToolAgent('Dùng demo_echo với hello',[],ctx),'DEMO: hello');
 assert.equal(createRegistry(ctx).resolve({function:{name:'demo_echo',arguments:'{\"text\":42}'}}),null);
 assert.deepEqual(hashes(),before);
 fs.writeFileSync(manifest,original);
 assert.ok(!createRegistry({}).tools.some(t=>t.function.name==='demo_echo'));
 } finally {fs.rmSync(sandbox,{recursive:true,force:true});}
});
test('manifest rejects traversal and duplicate plugin IDs',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'plugin-test-'));const config=path.join(dir,'config.json');
 try {for(const enabled of [['../escape'],['demo','demo']]){fs.writeFileSync(config,JSON.stringify({enabled}));assert.throws(()=>loadPlugins({}, {directory:dir,config}),/manifest/);}}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('unsupported schema and invalid executor rejected',()=>{
 const spec={type:'function',function:{name:'demo',description:'Demo',parameters:{type:'object',properties:{n:{type:'object'}},required:['n'],additionalProperties:false}}};
 assert.throws(()=>validateDefinition(spec,()=>{},false),/Unsupported/);
 assert.throws(()=>validateDefinition(spec,null,false),/Invalid/);
});

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createRegistry}=require('../tool_registry');
test('retired desktop implementations and plugin are absent',()=>{
 const root=path.resolve(__dirname,'../..');
 for(const p of ['core/desktop_tools.js','core/computer_control.js','plugins/desktop.js'])assert.equal(fs.existsSync(path.join(root,p)),false,p);
 assert.equal(require('../../config/plugins.json').enabled.includes('desktop'),false);
});
test('registry retains services but no retired desktop actions',()=>{
 const registry=createRegistry({getTime:()=>({}),readFile:()=>'',listDirectory:()=>'',writeFile:()=>''});
 assert.deepEqual(registry.tools.map(t=>t.function.name),['get_time','read_text_file','list_directory','write_file']);
 for(const name of ['open_app','open_note','create_note','copy_text'])assert.equal(registry.resolve({function:{name,arguments:'{}'}}),null);
});

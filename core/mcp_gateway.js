'use strict';
// Discovery never confers authority. Only explicitly supported capabilities are exposed.
const policy = Object.freeze({read_text_file:{keys:['path'],readOnly:true},list_directory:{keys:['path'],readOnly:true},write_file:{keys:['path','content'],readOnly:false}});
function discoverMcpTools(discovered, handlers, allowed) {
    if (!Array.isArray(allowed) || allowed.some(n=>!Object.hasOwn(policy,n))) throw new Error('Invalid MCP permission list');
    const out=[];
    for (const name of new Set(allowed)) {
        const matches=discovered.filter(t=>t.name===name);
        if(matches.length!==1 || typeof handlers[name]!=='function') continue;
        const schema=matches[0].inputSchema;
        const {keys,readOnly}=policy[name];
        if(schema?.type!=='object' || !schema.properties || !Array.isArray(schema.required) || schema.required.some(k=>!keys.includes(k)) || !keys.every(k=>schema.properties[k]?.type==='string')) continue;
        out.push({name,readOnly,execute:handlers[name]});
    }
    return out;
}
module.exports={discoverMcpTools};

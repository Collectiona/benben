'use strict';
const {loadPlugins, validateDefinition, validateSchema, validateValue} = require('./plugin_loader');

// Only the registry grants executable capabilities. Model output is never a shell command.
function definition(name, description, properties = {}, required = Object.keys(properties)) {
    return {type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}};
}
function parseArgs(call, schema) {
    try {
        const raw = call?.function?.arguments;
        if (typeof raw !== 'string' || raw.length > 100000) return null;
        validateSchema(schema);
        const args = JSON.parse(raw);
        return validateValue(args,schema) ? args : null;
    } catch { return null; }
}
function createRegistry(ctx) {
    const entries = new Map();
    function add(spec, execute, {readOnly=false}={}) {
        validateDefinition(spec, execute, readOnly);
        const name = spec.function.name;
        if (entries.has(name)) throw new Error('Duplicate tool '+name);
        entries.set(name, {spec,execute,readOnly});
    }
    loadPlugins({ctx, add, definition});
    for (const t of ctx.extraMcpCapabilities || []) {
        if (t.readOnly !== true || entries.has(t.name)) continue;
        add({type:"function",function:{name:t.name,description:t.description,parameters:t.schema}},args=>t.execute(args,ctx.signal),{readOnly:true});
    }
    return {
        tools: [...entries.values()].map(e=>e.spec),
        readOnlyTools: [...entries.values()].filter(e=>e.readOnly).map(e=>e.spec),
        resolve(call) {
            const entry=entries.get(call?.function?.name);
            if (!entry) return null;
            const args=parseArgs(call,entry.spec.function.parameters);
            return args === null ? null : {name:entry.spec.function.name,args,execute:entry.execute,readOnly:entry.readOnly};
        }
    };
}
module.exports={createRegistry,parseArgs};

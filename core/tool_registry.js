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
    const observations = new Map();
    function add(spec, execute, {readOnly=false,category='general'}={}) {
        validateDefinition(spec, execute, readOnly);
        if(typeof category!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/.test(category))throw new Error('Invalid tool category');
        const name = spec.function.name;
        if (entries.has(name)) throw new Error('Duplicate tool '+name);
        entries.set(name, {spec,execute,readOnly,category});
    }
    function addObservation({name,schema,match,execute,intents=[]}) {
        if(!/^[a-z][a-z0-9_]{0,63}$/.test(name)||typeof match!=='function'||typeof execute!=='function'||observations.has(name)) throw Error('Invalid observation registration');
        validateSchema(schema);
        if(schema.type!=='object')throw Error('Invalid observation schema');
        if(!Array.isArray(intents)||intents.length>16||!intents.every(i=>typeof i.description==='string'&&i.description.length<=300&&Array.isArray(i.examples)&&i.examples.length<=20&&i.examples.every(e=>typeof e==='string'&&e.length<=250)&&validateValue(i.args,schema)))throw Error('Invalid observation intents');
        observations.set(name,{name,schema,match,execute,intents});
    }
    loadPlugins({ctx, add, definition, addObservation});
    for (const t of ctx.extraMcpCapabilities || []) {
        if (t.readOnly !== true || entries.has(t.name)) continue;
        add({type:"function",function:{name:t.name,description:t.description,parameters:t.schema}},args=>t.execute(args,ctx.signal),{readOnly:true,category:'mcp'});
    }
    return {
        observationIntents: [...observations.values()].map(({name,intents})=>({name,intents})),
        toolsFor(categories=['general']) { const allowed=new Set(categories);return [...entries.values()].filter(e=>allowed.has(e.category)).map(e=>e.spec); },
        readOnlyToolsFor(categories=['general']) { const allowed=new Set(categories);return [...entries.values()].filter(e=>e.readOnly&&allowed.has(e.category)).map(e=>e.spec); },
        resolveObservation(name,args) {
            const o=observations.get(name);
            return o&&validateValue(args,o.schema)?{name,args,execute:o.execute}:null;
        },
        matchObservation(command) {
            const matches=[];
            for(const o of observations.values()) {
                const args=o.match(command);
                if(args!==null&&args!==undefined&&validateValue(args,o.schema)) matches.push({name:o.name,args,execute:o.execute});
            }
            return matches.length===1?matches[0]:null;
        },
        tools: [...entries.values()].map(e=>e.spec),
        readOnlyTools: [...entries.values()].filter(e=>e.readOnly).map(e=>e.spec),
        resolve(call) {
            const entry=entries.get(call?.function?.name);
            if (!entry) return null;
            const args=parseArgs(call,entry.spec.function.parameters);
            return args === null ? null : {name:entry.spec.function.name,args,execute:entry.execute,readOnly:entry.readOnly,category:entry.category};
        }
    };
}
module.exports={createRegistry,parseArgs};

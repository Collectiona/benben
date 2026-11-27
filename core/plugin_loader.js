'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../plugins');
const config = path.resolve(__dirname, '../config/plugins.json');
function validPrimitive(value, type) {
    if (type === 'integer') return Number.isSafeInteger(value);
    if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
    return typeof value === type;
}
// A deliberately bounded JSON Schema subset. Reject unknown constraints rather than ignore them.
function validateSchema(rule, depth = 0) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || depth > 5) throw new Error('Unsupported schema depth or type');
    const primitive = ['string','number','integer','boolean'].includes(rule.type);
    const allowed = ['type','description','enum'];
    if (rule.type === 'object') allowed.push('properties','required','additionalProperties');
    else if (rule.type === 'array') allowed.push('items','maxItems','minItems');
    else if (!primitive) throw new Error('Unsupported schema type');
    if (Object.keys(rule).some(k=>!allowed.includes(k))) throw new Error('Unsupported schema constraint');
    if (rule.enum !== undefined && (!primitive || !Array.isArray(rule.enum) || !rule.enum.length || !rule.enum.every(v=>validPrimitive(v,rule.type)))) throw new Error('Unsupported enum');
    if (rule.type === 'object') {
        if (rule.additionalProperties !== false || !rule.properties || typeof rule.properties !== 'object' || Array.isArray(rule.properties) || !Array.isArray(rule.required) || new Set(rule.required).size !== rule.required.length || !rule.required.every(k=>Object.hasOwn(rule.properties,k))) throw new Error('Unsupported object schema');
        if (Object.keys(rule.properties).length > 32) throw new Error('Unsupported object size');
        for (const [key, child] of Object.entries(rule.properties)) {
            if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || ['constructor','prototype','__proto__'].includes(key)) throw new Error('Unsupported property');
            validateSchema(child,depth+1);
        }
    }
    if (rule.type === 'array') {
        for (const k of ['minItems','maxItems']) if (rule[k] !== undefined && (!Number.isSafeInteger(rule[k]) || rule[k]<0 || rule[k]>64)) throw new Error('Unsupported array bound');
        if ((rule.minItems??0) > (rule.maxItems??64)) throw new Error('Unsupported array bounds');
        validateSchema(rule.items,depth+1);
    }
}
function validateDefinition(spec, execute, readOnly) {
    const f = spec?.function;
    const p = f?.parameters;
    if (spec?.type !== 'function' || !/^[a-z][a-z0-9_]{0,63}$/.test(f?.name || '') || typeof f.description !== 'string' || !f.description.trim() || typeof execute !== 'function' || typeof readOnly !== 'boolean' || p?.type !== 'object') throw new Error('Invalid plugin tool definition');
    validateSchema(p);
}
function validateValue(value, rule, key = '', depth = 0) {
    if (depth>5) return false;
    if (rule.type === 'object') {
        return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).every(k=>Object.hasOwn(rule.properties,k)) && rule.required.every(k=>Object.hasOwn(value,k)) && Object.entries(value).every(([k,v])=>validateValue(v,rule.properties[k],k,depth+1));
    }
    if (rule.type === 'array') return Array.isArray(value) && value.length >= (rule.minItems??0) && value.length <= (rule.maxItems??64) && value.every(v=>validateValue(v,rule.items,key,depth+1));
    if (!validPrimitive(value,rule.type)) return false;
    if (rule.type==='string' && (!value.trim() || value.length>(key==='content'?20000:4000))) return false;
    return !rule.enum || rule.enum.includes(value);
}
function loadPlugins(api, options = {}) {
    const directory = options.directory || root;
    const manifest = options.config || config;
    const names = JSON.parse(fs.readFileSync(manifest,'utf8')).enabled;
    if (!Array.isArray(names) || new Set(names).size !== names.length || !names.every(n=>typeof n==='string' && /^[a-z][a-z0-9_-]*$/.test(n))) throw new Error('Invalid plugin manifest');
    const realRoot = fs.realpathSync(directory);
    for (const name of names) {
        const file = path.join(realRoot,name+'.js');
        if (fs.lstatSync(file).isSymbolicLink() || path.dirname(fs.realpathSync(file)) !== realRoot) throw new Error('Invalid plugin path: '+name);
        const register = require(file);
        if (typeof register !== 'function') throw new Error('Invalid plugin contract: '+name);
        const result = register(api);
        if (result !== undefined) throw new Error('Plugin registration must be synchronous: '+name);
    }
}
module.exports = {loadPlugins, validateDefinition, validPrimitive, validateSchema, validateValue};

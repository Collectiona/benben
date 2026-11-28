'use strict';
// Structured speech evidence within the existing project memory directory.
// Only explicit user-confirmed corrections may be supplied by the caller.
// No model, embedding, automatic learning or mutation of existing fact files.
const fs = require('node:fs/promises');
const path = require('node:path');
const FILE = 'speech_corrections.jsonl';
const MAX_ROWS = 10000;
const MAX_BYTES = 4 * 1024 * 1024;
function normalize(value) {
    return String(value).normalize('NFC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('vi');
}
function term(value) {
    if (typeof value !== 'string' || /[\r\n\u0000-\u001f]/u.test(value)) throw Error('Invalid speech term');
    const clean = value.normalize('NFC').trim().replace(/\s+/gu,' ');
    if (!clean || clean.length > 120 || !/[\p{L}\p{N}]/u.test(clean)) throw Error('Invalid speech term');
    return clean;
}
function grams(value) {
    const s = ' ' + normalize(value).normalize('NFD').replace(/\p{M}/gu,'').replace(/đ/gu,'d').replace(/[^\p{L}\p{N} ]/gu,'') + ' ';
    const chars = Array.from(s), out = new Set();
    for(let i=0;i<chars.length-1;i++) out.add(chars[i]+chars[i+1]);
    return out;
}
function createSpeechMemory(projectDir) {
    const file = path.join(projectDir,'memory',FILE);
    let aliases = new Map(), words = new Map(), index = new Map(), rows = 0, bytes = 0, loaded = false;
    let queue = Promise.resolve();
    function serial(fn) {
        const result = queue.then(fn);
        queue = result.catch(()=>{});
        return result;
    }
    function apply(row) {
        const key = normalize(row.heard), target = normalize(row.correct);
        if (!aliases.has(key)) aliases.set(key,new Set());
        aliases.get(key).add(target);
        if (!words.has(target)) {
            words.set(target,row.correct);
            for(const gram of grams(target)){
                if(!index.has(gram)) index.set(gram,new Set());
                index.get(gram).add(target);
            }
        }
        rows++;
    }
    function validate(row) {
        if (!row || row.confirmed !== true) throw Error('Explicit confirmation required');
        const heard = term(row.heard), correct = term(row.correct);
        return {heard,correct,confirmed:true};
    }
    async function load() {
        if(loaded) return;
        let data = '';
        try {
            const info=await fs.lstat(file);
            if(!info.isFile() || info.size>MAX_BYTES) throw Error('Invalid speech memory file');
            data=await fs.readFile(file,'utf8');
        } catch(error) { if(error.code!=='ENOENT') throw error; }
        // Validate the complete file before publishing the in-memory index.
        const records=data.split('\n').filter(s=>s.trim()).map(s=>validate(JSON.parse(s)));
        if(records.length>MAX_ROWS) throw Error('Speech memory limit reached');
        aliases=new Map();words=new Map();index=new Map();rows=0;
        records.forEach(apply);
        bytes=Buffer.byteLength(data);loaded=true;
    }
    function lookup(heard) {
        const choices=aliases.get(normalize(heard));
        if(!choices || choices.size!==1) return null;
        return words.get(choices.values().next().value);
    }
    function suggest(heard, limit=5) {
        const query=grams(term(heard));
        const counts=new Map();
        for(const gram of query) for(const key of index.get(gram)||[]) counts.set(key,(counts.get(key)||0)+1);
        const known=aliases.get(normalize(heard))||new Set();
        for(const key of known) if(!counts.has(key)) counts.set(key,0);
        return [...counts].map(([key,overlap])=>({text:words.get(key),score:known.has(key)?1:2*overlap/(query.size+grams(key).size)}))
            .filter(x=>x.score>=0.25).sort((a,b)=>b.score-a.score||a.text.localeCompare(b.text,'vi'))
            .slice(0,Number.isInteger(limit)?Math.max(0,Math.min(10,limit)):5);
    }
    return {
        lookup: heard=>serial(async()=>{await load();return lookup(heard);}),
        suggest: (heard,limit)=>serial(async()=>{await load();return suggest(heard,limit);}),
        hotwords: (limit=32)=>serial(async()=>{await load();return [...words.values()].slice(-(Number.isInteger(limit)?Math.max(1,Math.min(64,limit)):32));}),
        confirm: record=>serial(async()=>{
            const row=validate(record);
            await load();
            if(aliases.get(normalize(row.heard))?.has(normalize(row.correct))) return {status:'duplicate',replacement:lookup(row.heard)};
            const line=JSON.stringify(row)+'\n';
            if(rows>=MAX_ROWS||bytes+Buffer.byteLength(line)>MAX_BYTES) throw Error('Speech memory limit reached');
            await fs.mkdir(path.dirname(file),{recursive:true});
            await fs.appendFile(file,line,{encoding:'utf8',mode:0o600});
            apply(row);bytes+=Buffer.byteLength(line);
            const replacement=lookup(row.heard);
            return {status:replacement===null?'ambiguous':'saved',replacement};
        })
    };
}
module.exports={createSpeechMemory,FILE};

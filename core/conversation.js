"use strict";
const fs=require("node:fs");
const path=require("node:path");
function createConversation(CONFIG) {
const ARCHIVE_PATH = path.join(CONFIG.projectDir, "data", "conversation_archive.jsonl");
const ARCHIVE_LIMIT = 4 * 1024 * 1024;
let cached = null;
const HISTORY_PATH = path.join(CONFIG.projectDir, "data", "conversation_history.json");
function readHistory() {
    if (cached !== null) return cached.slice();
    try {
        const parsed = JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8"));
        if (!Array.isArray(parsed)) return [];
        cached = parsed.filter(m => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
            .slice(-CONFIG.historyTurns * 2);
        return cached.slice();
    } catch (error) {
        if (error.code !== "ENOENT") console.warn("[History] Không đọc được lịch sử:", error.message);
        return [];
    }
}
function saveHistory(history) {
    const dir = path.dirname(HISTORY_PATH);
    fs.mkdirSync(dir, {recursive:true});
    const temp = HISTORY_PATH + ".tmp-" + process.pid;
    try {
        fs.writeFileSync(temp, JSON.stringify(history.slice(-CONFIG.historyTurns * 2), null, 2), {encoding:"utf8", flag:"w"});
        fs.renameSync(temp, HISTORY_PATH);
        cached = history.slice(-CONFIG.historyTurns * 2);
        if (!history.length) for (const p of [ARCHIVE_PATH, ARCHIVE_PATH+".1"]) { try { fs.unlinkSync(p); } catch(e) { if(e.code!=="ENOENT") throw e; } }
    } finally { try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch {} }
}

function record(history,input,answer) {
 const turn=[{role:"user",content:input},{role:"assistant",content:answer}];
 history.push(...turn);
 if (CONFIG.archiveHistory) {
   try {
     fs.mkdirSync(path.dirname(ARCHIVE_PATH),{recursive:true});
     const line=JSON.stringify({timestamp:new Date().toISOString(),messages:turn})+"\n";
     if(Buffer.byteLength(line)<=ARCHIVE_LIMIT){
       if(fs.existsSync(ARCHIVE_PATH)&&fs.statSync(ARCHIVE_PATH).size+Buffer.byteLength(line)>ARCHIVE_LIMIT){fs.rmSync(ARCHIVE_PATH+".1",{force:true});fs.renameSync(ARCHIVE_PATH,ARCHIVE_PATH+".1");}
       fs.appendFileSync(ARCHIVE_PATH,line,{encoding:"utf8"});
     }
   } catch(e){console.warn("[History] Archive write failed:",e.message);}
 }
 while(history.length>CONFIG.historyTurns*2) history.splice(0,2);
 saveHistory(history);
}
return {readHistory,saveHistory,record};
}
module.exports={createConversation};

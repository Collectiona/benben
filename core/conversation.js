"use strict";
const fs=require("node:fs");
const path=require("node:path");
function createConversation(CONFIG) {
const HISTORY_PATH = path.join(CONFIG.projectDir, "data", "conversation_history.json");
function readHistory() {
    try {
        const parsed = JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8"));
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(m => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
            .slice(-CONFIG.historyTurns * 2);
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
    } finally { try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch {} }
}

function record(history,input,answer) {
 history.push({role:"user",content:input},{role:"assistant",content:answer});
 while(history.length>CONFIG.historyTurns*2) history.splice(0,2);
 saveHistory(history);
}
return {readHistory,saveHistory,record};
}
module.exports={createConversation};

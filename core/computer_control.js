"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const APPS = {
    "notepad": "notepad.exe",
    "calculator": "calc.exe",
    "paint": "mspaint.exe",
    "file explorer": "explorer.exe",
    "task manager": "taskmgr.exe"
};

function focusWindow(exe) {
    const names = {
        "notepad.exe": "notepad",
        "calc.exe": "CalculatorApp",
        "mspaint.exe": "mspaint",
        "explorer.exe": "explorer",
        "taskmgr.exe": "Taskmgr"
    };

    const name = names[exe];
    if (!name) return;

    const script = `
        $ws = New-Object -ComObject WScript.Shell

        for ($i = 0; $i -lt 15; $i++) {
            $proc = Get-Process -Name '${name}' -ErrorAction SilentlyContinue |
                Where-Object { $_.MainWindowHandle -ne 0 } |
                Sort-Object StartTime -Descending |
                Select-Object -First 1

            if ($proc) {
                if ($ws.AppActivate($proc.Id)) {
                    exit 0
                }
            }

            Start-Sleep -Milliseconds 200
        }

        exit 1
    `;

    const child = spawn("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script
    ], {
        windowsHide: true,
        stdio: "ignore",
        shell: false
    });

    child.on("error", () => {});
    child.on("close", code => {
        console.log("[WINDOW FOCUS]", exe,
            code === 0 ? "OK" : "FAILED");
    });
}

function launch(exe, args = []) {
    return new Promise((resolve, reject) => {
        const child = spawn(exe, args, {
            detached: true,
            stdio: "ignore",
            shell: false
        });

        child.once("error", reject);
        child.once("spawn", () => {
            child.unref();
            focusWindow(exe);
            resolve();
        });
    });
}

function clipboard(text) {
    return new Promise((resolve, reject) => {
        const child = spawn("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())"
        ], {
            stdio: ["pipe", "ignore", "pipe"],
            windowsHide: true
        });

        let error = "";
        child.stderr.on("data", b => error += b);
        child.on("error", reject);
        child.stdin.on("error", reject);
        child.on("close", code => {
            if (code === 0) resolve();
            else reject(new Error(error || "Clipboard failed"));
        });

        child.stdin.end(text, "utf8");
    });
}

async function handle(input, ctx) {
    const raw = input.normalize("NFC").trim()
        .replace(/^(?:(?:ben|jarvis|ờ|ừ|ừm|ờm|à|ờ thì)[,:\s]+)+/iu, "")
        .replace(/^(copy|sao chép|mở|tạo)[,：:]+\s*/iu, "$1 ")
        .replace(/^(?:tao ghi chú|tại cư chú|tạo gửi chú|tại ghi chú)\s+/iu, "tạo ghi chú ")
        .replace(/^mở\s+(?:cái chút|cái chú|ghi chút)(?=\s|$)/iu, "mở ghi chú")
        .replace(/^mở\s+(?:nốt bác|nốt bát|nốt bạc)[.!?]*$/iu, "mở notepad");
    const text = raw.replace(/[.!]+$/u, "").trim();

    if (/^(?:dung|stop|dừng|dừng lại|ngừng|im đi)[.!?]*$/iu.test(raw)) {
        return "Đã dừng.";
    }

    // Explicit commands only.
    if (/^(?:đừng|không được|không cần|chưa cần|nếu|giả sử)/iu.test(text)) {
        return null;
    }

    const command = text.replace(
        /^(?:ben[,:\s]+|jarvis[,:\s]+|hãy\s+|giúp tôi\s+)+/iu, ""
    ).trim();

    if (/^(?:đừng|không được|không cần|chưa cần|nếu|giả sử)/iu.test(command)) return null;

    const open = command.match(/^(?:mở|khởi động)\s+(.+)$/iu);
    const note = command.match(/^(?:tạo note|tạo ghi chú)\s*[:：]?\s+(.+)$/isu);
    const copy = command.match(/^(?:copy|sao chép)\s*[:：]?\s+(.+)$/isu);

    let action = null;

    if (note) {
        action = { type: "create_note", text: note[1] };
    } else if (copy) {
        action = {
            type: "copy_text",
            text: copy[1].replace(/^nội dung\s*[:：]?\s+/iu, "")
        };
    } else if (open) {
        const target = open[1]
            .replace(/\s+giúp tôi$/iu, "")
            .toLowerCase().trim();

        if (/^(?:note|ghi chú)(?:\s+(?:mới nhất|gần nhất))?$/iu.test(target)) {
            action = { type: "open_note" };
        } else if (target === "máy tính") {
            action = { type: "open_app", app: "calculator" };
        } else if (Object.hasOwn(APPS, target)) {
            action = { type: "open_app", app: target };
        }
    }

    // Native tool selection for explicit or short potentially misrecognized commands.
    if (!action) {
        const explicit = /^(?:mở|khởi động|tạo|copy|sao chép)\s+/iu.test(command);
        if (/\?|(?:là gì|tại sao|như thế nào|được không)/iu.test(command)) return null;
        if (!explicit && command.split(/\s+/).length > 8) return null;
        try {
            action = await require("./desktop_tools").classify(command, ctx);
        } catch (err) {
            ctx.checkAbort(ctx.signal);
            console.error("[COMPUTER ERROR] Native tool selection:", err.message);
            return explicit ? "Không thể phân tích lệnh công cụ." : null;
        }
        if (!action) return explicit ? "Tôi chưa hiểu rõ thao tác cậu chủ yêu cầu." : null;
        if (action.type === "denied") return "Ứng dụng này chưa được cấp quyền.";
        console.log("[COMPUTER INTENT]", action.type, action.app || "");
    }

    return executeAction(action, ctx);
}

// Shared executor; the production Agent supplies validated registry actions.
async function executeAction(action, ctx) {
    if (!action || typeof action !== "object") throw new Error("Invalid desktop action");
    ctx.checkAbort(ctx.signal);
    console.log("[COMPUTER EXECUTE]", action.type);
    ctx.checkAbort(ctx.signal);

    try {
        if (action.type === "open_app") {
            if (!Object.hasOwn(APPS, action.app)) {
                return "Ứng dụng này chưa được cấp quyền.";
            }

            await launch(APPS[action.app]);
            return "Đã gửi lệnh mở " + action.app + ".";
        }

        if (action.type === "copy_text") {
            if (typeof action.text !== "string" ||
                !action.text.trim() ||
                action.text.length > 4000) {
                return "Chưa có nội dung hợp lệ để sao chép.";
            }

            await clipboard(action.text);
            return "Đã sao chép vào clipboard.";
        }

        const dir = path.join(ctx.projectDir, "notes");

        if (action.type === "create_note") {
            if (typeof action.text !== "string" ||
                !action.text.trim() ||
                action.text.length > 4000) {
                return "Chưa có nội dung ghi chú hợp lệ.";
            }

            await fs.promises.mkdir(dir, { recursive: true });

            if (fs.lstatSync(dir).isSymbolicLink()) {
                return "Thư mục ghi chú không hợp lệ.";
            }

            const name = "note_" + Date.now() + "_" +
                crypto.randomUUID().slice(0, 8) + ".txt";

            const file = path.join(dir, name);

            await fs.promises.writeFile(file, action.text, {
                encoding: "utf8",
                flag: "wx"
            });

            const saved = await fs.promises.readFile(file, "utf8");

            if (saved !== action.text) {
                return "Không xác minh được nội dung ghi chú.";
            }

            return "Đã lưu ghi chú.";
        }

        if (action.type === "open_note") {
            if (!fs.existsSync(dir)) return "Chưa có ghi chú.";

            if (fs.lstatSync(dir).isSymbolicLink()) {
                return "Thư mục ghi chú không hợp lệ.";
            }

            const files = fs.readdirSync(dir, { withFileTypes: true })
                .filter(f => f.isFile() && f.name.endsWith(".txt"))
                .map(f => ({
                    file: path.join(dir, f.name),
                    time: fs.statSync(path.join(dir, f.name)).mtimeMs
                }))
                .sort((a, b) => b.time - a.time);

            if (!files.length) return "Chưa có ghi chú.";

            await launch("notepad.exe", [files[0].file]);
            return "Đã gửi lệnh mở ghi chú mới nhất.";
        }

        return null;

    } catch (error) {
        console.error("[COMPUTER ERROR]", error.message);
        return "Thao tác không thành công: " + error.message;
    }
}

module.exports = { handle, executeAction };
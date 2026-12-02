'use strict';

const os = require('node:os');
const path = require('node:path');

function resolveTaskStateDir(env = process.env) {
    if (typeof env.JARVIS_TASK_STATE_DIR === 'string' && env.JARVIS_TASK_STATE_DIR.trim()) {
        return path.resolve(env.JARVIS_TASK_STATE_DIR);
    }

    // Keep the established production store when using the default project.
    // An explicitly isolated project must not initialize the user's global task store.
    if (typeof env.JARVIS_PROJECT_DIR === 'string' && env.JARVIS_PROJECT_DIR.trim()) {
        return path.join(path.resolve(env.JARVIS_PROJECT_DIR), 'data', 'action_tasks');
    }

    return path.join(env.LOCALAPPDATA || os.homedir(), 'BEN', 'action_tasks');
}

module.exports = { resolveTaskStateDir };

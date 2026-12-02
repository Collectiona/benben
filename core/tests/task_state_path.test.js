'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveTaskStateDir } = require('../../app/task_state_path');

test('explicit task state directory takes precedence over project and user defaults', () => {
    const resolved = resolveTaskStateDir({
        JARVIS_TASK_STATE_DIR: '.scratch/tasks',
        JARVIS_PROJECT_DIR: '.scratch/project',
        LOCALAPPDATA: '.user-local',
    });

    assert.equal(resolved, path.resolve('.scratch/tasks'));
});

test('an explicit project directory isolates persistent tasks under that project', () => {
    const resolved = resolveTaskStateDir({
        JARVIS_PROJECT_DIR: '.scratch/project',
        LOCALAPPDATA: '.user-local',
    });

    assert.equal(resolved, path.join(path.resolve('.scratch/project'), 'data', 'action_tasks'));
    assert.ok(!resolved.startsWith(path.resolve('.user-local')));
});

test('the default production project keeps the existing LocalAppData task store', () => {
    assert.equal(
        resolveTaskStateDir({ LOCALAPPDATA: 'C:/Users/test/AppData/Local' }),
        path.join('C:/Users/test/AppData/Local', 'BEN', 'action_tasks'),
    );
});

test('the default task store falls back to the home directory when LocalAppData is absent', () => {
    assert.equal(resolveTaskStateDir({}), path.join(require('node:os').homedir(), 'BEN', 'action_tasks'));
});

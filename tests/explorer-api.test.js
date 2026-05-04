const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, WORKSPACE_MANAGER } = require('../server');

const TEST_ROOT = path.join(os.homedir(), '.clawdilla-test-tmp');
fs.mkdirSync(TEST_ROOT, { recursive: true });

function makeTempDir(prefix) {
    return fs.mkdtempSync(path.join(TEST_ROOT, prefix));
}

async function jsonRequest(baseUrl, pathname, options = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, options);
    const body = await response.json();
    return { status: response.status, body };
}

test('POST /api/file/mkdir creates a directory inside the requested workspace', async (t) => {
    const workspace = makeTempDir('explorer-mkdir-');
    const originalState = WORKSPACE_MANAGER.getState();
    const server = app.listen(0);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    WORKSPACE_MANAGER.saveState({
        workspaces: [...originalState.workspaces, { name: 'test-workspace', path: workspace }],
        activeWorkspace: workspace
    });

    t.after(() => {
        server.close();
        WORKSPACE_MANAGER.saveState(originalState);
        fs.rmSync(workspace, { recursive: true, force: true });
    });

    const result = await jsonRequest(baseUrl, '/api/file/mkdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'notes/daily', workspace })
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.path, 'notes/daily');
    assert.equal(fs.statSync(path.join(workspace, 'notes', 'daily')).isDirectory(), true);
});

test('POST /api/file/rename renames files and preserves workspace boundaries', async (t) => {
    const workspace = makeTempDir('explorer-rename-');
    const originalState = WORKSPACE_MANAGER.getState();
    const server = app.listen(0);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const originalFile = path.join(workspace, 'draft.txt');
    fs.writeFileSync(originalFile, 'hello', 'utf-8');

    WORKSPACE_MANAGER.saveState({
        workspaces: [...originalState.workspaces, { name: 'test-workspace', path: workspace }],
        activeWorkspace: workspace
    });

    t.after(() => {
        server.close();
        WORKSPACE_MANAGER.saveState(originalState);
        fs.rmSync(workspace, { recursive: true, force: true });
    });

    const result = await jsonRequest(baseUrl, '/api/file/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPath: 'draft.txt', newPath: 'archive/final.txt', workspace })
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.oldPath, 'draft.txt');
    assert.equal(result.body.newPath, 'archive/final.txt');
    assert.equal(fs.existsSync(originalFile), false);
    assert.equal(fs.readFileSync(path.join(workspace, 'archive', 'final.txt'), 'utf-8'), 'hello');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createWorkspaceManager } = require('../workspace-manager');

function makeTempDir(prefix) {
    const base = path.join(os.homedir(), '.clawdilla-test-tmp');
    fs.mkdirSync(base, { recursive: true });
    return fs.mkdtempSync(path.join(base, prefix));
}

test('workspace manager adds, renames, selects, and removes workspaces', () => {
    const root = makeTempDir('clawdilla-workspaces-');
    const defaultWorkspace = path.join(root, 'default-space');
    const extraWorkspace = path.join(root, 'extra-space');
    fs.mkdirSync(defaultWorkspace, { recursive: true });
    fs.mkdirSync(extraWorkspace, { recursive: true });

    const manager = createWorkspaceManager({
        defaultWorkspace,
        stateFilePath: path.join(root, 'state', 'workspaces.json')
    });

    const initial = manager.getState();
    assert.equal(initial.workspaces.length, 1);
    assert.equal(initial.activeWorkspace, path.resolve(defaultWorkspace));

    manager.addWorkspace(extraWorkspace, 'Extra');
    let state = manager.getState();
    assert.equal(state.workspaces.length, 2);
    assert.ok(state.workspaces.find((workspace) => workspace.name === 'Extra'));

    manager.renameWorkspace(extraWorkspace, 'Renamed');
    state = manager.getState();
    assert.ok(state.workspaces.find((workspace) => workspace.name === 'Renamed'));

    manager.setActiveWorkspace(extraWorkspace);
    state = manager.getState();
    assert.equal(state.activeWorkspace, path.resolve(extraWorkspace));

    manager.removeWorkspace(extraWorkspace);
    state = manager.getState();
    assert.equal(state.workspaces.length, 1);
    assert.equal(state.activeWorkspace, path.resolve(defaultWorkspace));
});

test('workspace manager rejects protected system paths', () => {
    const root = makeTempDir('clawdilla-workspaces-');
    const defaultWorkspace = path.join(root, 'default-space');
    fs.mkdirSync(defaultWorkspace, { recursive: true });

    const manager = createWorkspaceManager({
        defaultWorkspace,
        stateFilePath: path.join(root, 'state', 'workspaces.json')
    });

    assert.throws(() => manager.validateWorkspaceToAdd('/usr'), /protected system directory/);
});

test('workspace suggestions stay inside trusted roots', () => {
    const root = makeTempDir('clawdilla-workspaces-');
    const defaultWorkspace = path.join(root, 'default-space');
    const nestedWorkspace = path.join(defaultWorkspace, 'project-a');
    fs.mkdirSync(nestedWorkspace, { recursive: true });

    const manager = createWorkspaceManager({
        defaultWorkspace,
        stateFilePath: path.join(root, 'state', 'workspaces.json')
    });

    const suggestions = manager.listWorkspaceSuggestions(defaultWorkspace);
    assert.ok(suggestions.some((entry) => entry === path.resolve(nestedWorkspace)));

    const outsideSuggestions = manager.listWorkspaceSuggestions('/etc');
    assert.equal(outsideSuggestions.length, 0);
});

const fs = require('fs');
const os = require('os');
const path = require('path');

const BLOCKED_ROOTS = [
    '/etc',
    '/usr',
    '/var',
    '/bin',
    '/sbin',
    '/boot',
    '/proc',
    '/sys',
    '/dev',
    '/lib',
    '/lib64',
    '/opt/homebrew'
].map((entry) => path.resolve(entry));

function isWithin(childPath, parentPath) {
    const child = path.resolve(childPath);
    const parent = path.resolve(parentPath);
    return child === parent || child.startsWith(parent + path.sep);
}

function cleanWorkspaceName(name, fallbackPath) {
    const trimmed = String(name || '').trim();
    if (trimmed) return trimmed;
    return path.basename(fallbackPath) || fallbackPath;
}

function dedupeWorkspaces(workspaces) {
    const seen = new Set();
    const result = [];

    for (const workspace of workspaces) {
        if (!workspace?.path) continue;
        const resolvedPath = path.resolve(workspace.path);
        if (seen.has(resolvedPath)) continue;
        seen.add(resolvedPath);
        result.push({
            name: cleanWorkspaceName(workspace.name, resolvedPath),
            path: resolvedPath
        });
    }

    return result;
}

function createWorkspaceManager({ defaultWorkspace, stateFilePath }) {
    const defaultWorkspacePath = path.resolve(defaultWorkspace || os.homedir());
    const statePath = path.resolve(stateFilePath || path.join(__dirname, 'workspace-state.json'));

    function ensureStateDir() {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
    }

    function isBlockedWorkspace(candidatePath) {
        return BLOCKED_ROOTS.some((blockedRoot) => isWithin(candidatePath, blockedRoot));
    }

    function validateExistingDirectory(candidatePath) {
        const resolvedPath = path.resolve(candidatePath);
        if (!fs.existsSync(resolvedPath)) {
            throw new Error(`Path does not exist: ${resolvedPath}`);
        }
        if (!fs.statSync(resolvedPath).isDirectory()) {
            throw new Error(`Path is not a directory: ${resolvedPath}`);
        }
        if (isBlockedWorkspace(resolvedPath)) {
            throw new Error(`Path points to a protected system directory: ${resolvedPath}`);
        }
        return resolvedPath;
    }

    function validateWorkspaceToAdd(candidatePath) {
        return validateExistingDirectory(candidatePath);
    }

    function loadState() {
        let rawState = {};

        if (fs.existsSync(statePath)) {
            try {
                rawState = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
            } catch (error) {
                rawState = {};
            }
        }

        const initialList = Array.isArray(rawState.workspaces) ? rawState.workspaces : [];
        const cleaned = dedupeWorkspaces(initialList)
            .filter((workspace) => fs.existsSync(workspace.path) && fs.statSync(workspace.path).isDirectory() && !isBlockedWorkspace(workspace.path));

        if (!cleaned.find((workspace) => workspace.path === defaultWorkspacePath) && fs.existsSync(defaultWorkspacePath)) {
            cleaned.unshift({
                name: cleanWorkspaceName('Home', defaultWorkspacePath),
                path: defaultWorkspacePath
            });
        }

        const activeWorkspace = (() => {
            const requested = rawState.activeWorkspace ? path.resolve(rawState.activeWorkspace) : '';
            if (requested && cleaned.find((workspace) => workspace.path === requested)) {
                return requested;
            }
            return cleaned[0]?.path || defaultWorkspacePath;
        })();

        return { workspaces: cleaned, activeWorkspace };
    }

    function saveState(nextState) {
        ensureStateDir();
        const safeState = {
            workspaces: dedupeWorkspaces(nextState.workspaces || []),
            activeWorkspace: path.resolve(nextState.activeWorkspace || defaultWorkspacePath)
        };
        fs.writeFileSync(statePath, JSON.stringify(safeState, null, 2), 'utf-8');
        return safeState;
    }

    function getState() {
        return loadState();
    }

    function getWorkspaces() {
        return getState().workspaces;
    }

    function getActiveWorkspace() {
        return getState().activeWorkspace;
    }

    function resolveTrustedWorkspace(candidatePath = '') {
        const state = getState();
        const requested = candidatePath ? validateExistingDirectory(candidatePath) : state.activeWorkspace;
        const trustedRoots = [os.homedir(), defaultWorkspacePath, ...state.workspaces.map((workspace) => workspace.path)]
            .map((entry) => path.resolve(entry));

        if (trustedRoots.some((root) => isWithin(requested, root))) {
            return requested;
        }

        throw new Error(`Path is outside trusted workspace roots: ${requested}`);
    }

    function setActiveWorkspace(candidatePath) {
        const workspacePath = resolveTrustedWorkspace(candidatePath);
        const state = getState();
        const exists = state.workspaces.find((workspace) => workspace.path === workspacePath);
        const nextState = {
            ...state,
            workspaces: exists ? state.workspaces : dedupeWorkspaces([...state.workspaces, { name: cleanWorkspaceName('', workspacePath), path: workspacePath }]),
            activeWorkspace: workspacePath
        };
        return saveState(nextState);
    }

    function addWorkspace(candidatePath, name = '') {
        const workspacePath = validateWorkspaceToAdd(candidatePath);
        const state = getState();
        if (state.workspaces.find((workspace) => workspace.path === workspacePath)) {
            throw new Error(`Workspace already exists: ${workspacePath}`);
        }
        const nextState = {
            ...state,
            workspaces: dedupeWorkspaces([
                ...state.workspaces,
                { name: cleanWorkspaceName(name, workspacePath), path: workspacePath }
            ])
        };
        return saveState(nextState);
    }

    function renameWorkspace(candidatePath, name) {
        const workspacePath = path.resolve(candidatePath);
        const state = getState();
        const updated = state.workspaces.map((workspace) => {
            if (workspace.path !== workspacePath) return workspace;
            return { ...workspace, name: cleanWorkspaceName(name, workspace.path) };
        });
        if (!updated.find((workspace) => workspace.path === workspacePath)) {
            throw new Error(`Workspace not found: ${workspacePath}`);
        }
        return saveState({ ...state, workspaces: updated });
    }

    function removeWorkspace(candidatePath) {
        const workspacePath = path.resolve(candidatePath);
        const state = getState();
        const filtered = state.workspaces.filter((workspace) => workspace.path !== workspacePath);
        if (filtered.length === state.workspaces.length) {
            throw new Error(`Workspace not found: ${workspacePath}`);
        }
        if (!filtered.length) {
            throw new Error('Cannot remove the last workspace');
        }
        const activeWorkspace = state.activeWorkspace === workspacePath ? filtered[0].path : state.activeWorkspace;
        return saveState({ workspaces: filtered, activeWorkspace });
    }

    function listWorkspaceSuggestions(prefix = '', limit = 12) {
        const normalizedPrefix = String(prefix || '').trim();
        const trustedRoots = dedupeWorkspaces([
            { path: os.homedir(), name: 'home' },
            { path: defaultWorkspacePath, name: 'default' },
            ...getWorkspaces()
        ]).map((workspace) => workspace.path);

        if (!normalizedPrefix) {
            return trustedRoots.slice(0, limit);
        }

        const target = normalizedPrefix.startsWith('~')
            ? path.resolve(normalizedPrefix.replace(/^~/, os.homedir()))
            : path.isAbsolute(normalizedPrefix)
                ? path.resolve(normalizedPrefix)
                : path.resolve(os.homedir(), normalizedPrefix);

        const suggestions = [];
        const addSuggestion = (candidate) => {
            const resolved = path.resolve(candidate);
            if (!suggestions.includes(resolved)) {
                suggestions.push(resolved);
            }
        };

        trustedRoots.forEach((root) => {
            if (root.toLowerCase().startsWith(target.toLowerCase())) {
                addSuggestion(root);
            }
        });

        const anchorRoots = trustedRoots.filter((root) => isWithin(target, root));
        if (!anchorRoots.length) {
            return suggestions.slice(0, limit);
        }

        const anchorRoot = anchorRoots.sort((a, b) => b.length - a.length)[0];
        const parentDir = fs.existsSync(target) && fs.statSync(target).isDirectory() ? target : path.dirname(target);
        const leaf = fs.existsSync(target) && fs.statSync(target).isDirectory() ? '' : path.basename(target);

        if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory() || !isWithin(parentDir, anchorRoot)) {
            return suggestions.slice(0, limit);
        }

        for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            if (leaf && !entry.name.toLowerCase().startsWith(leaf.toLowerCase())) continue;
            if (entry.name.startsWith('.') && !leaf.startsWith('.')) continue;
            addSuggestion(path.join(parentDir, entry.name));
            if (suggestions.length >= limit) break;
        }

        return suggestions.slice(0, limit);
    }

    return {
        BLOCKED_ROOTS,
        statePath,
        defaultWorkspacePath,
        getState,
        getWorkspaces,
        getActiveWorkspace,
        resolveTrustedWorkspace,
        validateWorkspaceToAdd,
        setActiveWorkspace,
        addWorkspace,
        renameWorkspace,
        removeWorkspace,
        listWorkspaceSuggestions,
        saveState,
        loadState
    };
}

module.exports = {
    BLOCKED_ROOTS,
    createWorkspaceManager,
    isWithin
};

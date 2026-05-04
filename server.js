const express = require('express');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const cors = require('cors');
const { createWorkspaceManager } = require('./workspace-manager');

const app = express();
const CONFIG_PATH = path.join(__dirname, 'config.json');

function defaultOpenClawPath(...parts) {
    return path.join(require('os').homedir(), '.openclaw', ...parts);
}

function firstExistingPath(candidates = []) {
    for (const candidate of candidates) {
        if (!candidate) continue;
        try {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        } catch (_) {}
    }
    return '';
}

function resolveSkillsDir(configuredPath = '') {
    const explicit = configuredPath ? path.resolve(configuredPath) : '';
    return firstExistingPath([
        explicit,
        defaultOpenClawPath('skills'),
        '/usr/lib/node_modules/openclaw/skills'
    ]) || explicit || defaultOpenClawPath('skills');
}

function formatSessionLabel(sessionKey, session = {}) {
    if (session.origin?.label) {
        return session.origin.label;
    }
    if (sessionKey === 'agent:main:main') {
        return 'Main';
    }
    const parts = String(sessionKey).split(':').filter(Boolean);
    return parts[parts.length - 1] || sessionKey;
}

function loadConfig() {
    const rawConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    return {
        server: {
            port: rawConfig.server?.port || 3000,
            host: rawConfig.server?.host || '0.0.0.0'
        },
        paths: {
            workspace: path.resolve(rawConfig.paths?.workspace || defaultOpenClawPath('workspace')),
            obsidianMemory: rawConfig.paths?.obsidianMemory || 'obsidian-vault/memory',
            obsidianIndex: rawConfig.paths?.obsidianIndex || 'obsidian-vault/index',
            agentsDir: path.resolve(rawConfig.paths?.agentsDir || defaultOpenClawPath('agents')),
            skillsDir: resolveSkillsDir(rawConfig.paths?.skillsDir || '')
        },
        frontend: {
            apiBase: rawConfig.frontend?.apiBase || 'http://localhost:3000',
            chatStorageKey: rawConfig.frontend?.chatStorageKey || 'clawdilla-chat-history'
        },
        gateway: {
            wsUrl: rawConfig.gateway?.wsUrl || 'ws://127.0.0.1:18789',
            clientId: rawConfig.gateway?.clientId || 'openclaw-control-ui',
            clientVersion: rawConfig.gateway?.clientVersion || '1.0.0',
            authToken: rawConfig.gateway?.authToken || ''
        }
    };
}

const config = loadConfig();
const PORT = config.server.port;
const HOST = config.server.host;
const DEFAULT_WORKSPACE_PATH = config.paths.workspace;
const AGENTS_DIR = config.paths.agentsDir;
const SKILLS_DIR = config.paths.skillsDir;
const OBSIDIAN_MEMORY_REL_PATH = config.paths.obsidianMemory;
const OBSIDIAN_INDEX_REL_PATH = config.paths.obsidianIndex;
const WORKSPACE_MANAGER = createWorkspaceManager({
    defaultWorkspace: DEFAULT_WORKSPACE_PATH,
    stateFilePath: path.join(__dirname, 'workspace-state.json')
});

function getWorkspaceFromRequest(req) {
    return req.query.workspace || req.body?.workspace || '';
}

function resolveRequestedWorkspace(req) {
    return WORKSPACE_MANAGER.resolveTrustedWorkspace(getWorkspaceFromRequest(req));
}

function resolveWorkspacePath(workspaceRoot, requestedPath = '') {
    const normalizedPath = path.normalize(requestedPath).replace(/^([.][.][/\\])+/, '');
    const resolvedWorkspace = path.resolve(workspaceRoot);
    const fullPath = path.resolve(resolvedWorkspace, normalizedPath);

    if (!fullPath.startsWith(resolvedWorkspace)) {
        throw new Error('Path escapes workspace');
    }

    return fullPath;
}

function getMemoryRoots(workspaceRoot) {
    return [
        path.resolve(workspaceRoot, OBSIDIAN_MEMORY_REL_PATH),
        path.resolve(workspaceRoot, OBSIDIAN_INDEX_REL_PATH)
    ];
}

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

function collectMarkdownFiles(rootDir) {
    const results = [];
    if (!fs.existsSync(rootDir)) return results;

    const walk = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
                results.push(full);
            }
        }
    };

    walk(rootDir);
    return results;
}

function buildMemoryGraph(workspaceRoot) {
    const memoryRoots = getMemoryRoots(workspaceRoot);
    const markdownFiles = memoryRoots.flatMap(collectMarkdownFiles);
    const nodes = [];
    const links = [];
    const aliasMap = new Map();

    for (const fullPath of markdownFiles) {
        const relativePath = path.relative(workspaceRoot, fullPath).replace(/\\/g, '/');
        const baseName = path.basename(fullPath, '.md');
        const group = relativePath.includes('/daily/') ? 'daily'
            : relativePath.includes('/concepts/') ? 'concept'
            : relativePath.includes('/index/') ? 'index'
            : 'memory';

        const node = {
            id: relativePath,
            label: baseName,
            path: relativePath,
            group
        };

        nodes.push(node);

        const aliases = new Set([
            baseName,
            relativePath.replace(/^obsidian-vault\//, '').replace(/\.md$/i, ''),
            relativePath.replace(/\.md$/i, '')
        ]);

        for (const alias of aliases) {
            aliasMap.set(alias, relativePath);
        }
    }

    const seenLinks = new Set();
    const wikilinkRegex = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;

    for (const node of nodes) {
        const fullPath = path.join(workspaceRoot, node.path);
        const content = fs.readFileSync(fullPath, 'utf-8');
        let match;

        while ((match = wikilinkRegex.exec(content)) !== null) {
            const rawTarget = match[1].trim().replace(/\\/g, '/');
            const targetPath = aliasMap.get(rawTarget) || aliasMap.get(rawTarget.replace(/\.md$/i, ''));
            if (!targetPath || targetPath === node.path) continue;

            const edgeKey = `${node.path}=>${targetPath}`;
            if (seenLinks.has(edgeKey)) continue;
            seenLinks.add(edgeKey);

            links.push({ source: node.path, target: targetPath });
        }
    }

    return { nodes, links };
}

// ============== File Explorer APIs ==============

app.get('/api/config', (req, res) => {
    const workspaceState = WORKSPACE_MANAGER.getState();
    res.json({
        success: true,
        config: {
            frontend: config.frontend,
            gateway: config.gateway,
            paths: {
                workspace: DEFAULT_WORKSPACE_PATH,
                obsidianMemory: config.paths.obsidianMemory,
                obsidianIndex: config.paths.obsidianIndex,
                agentsDir: config.paths.agentsDir,
                skillsDir: config.paths.skillsDir
            },
            server: config.server,
            workspaceState
        }
    });
});

app.get('/api/workspaces', (req, res) => {
    try {
        res.json({ success: true, ...WORKSPACE_MANAGER.getState() });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/workspace/suggestions', (req, res) => {
    try {
        const suggestions = WORKSPACE_MANAGER.listWorkspaceSuggestions(req.query.prefix || '', 12);
        res.json({ success: true, suggestions });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/workspaces/add', (req, res) => {
    const { path: workspacePath, name } = req.body || {};
    if (!workspacePath) {
        return res.status(400).json({ success: false, error: 'Workspace path is required' });
    }

    try {
        const state = WORKSPACE_MANAGER.addWorkspace(workspacePath, name || '');
        res.json({ success: true, ...state });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

app.post('/api/workspaces/rename', (req, res) => {
    const { path: workspacePath, name } = req.body || {};
    if (!workspacePath) {
        return res.status(400).json({ success: false, error: 'Workspace path is required' });
    }

    try {
        const state = WORKSPACE_MANAGER.renameWorkspace(workspacePath, name || '');
        res.json({ success: true, ...state });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

app.post('/api/workspaces/remove', (req, res) => {
    const { path: workspacePath } = req.body || {};
    if (!workspacePath) {
        return res.status(400).json({ success: false, error: 'Workspace path is required' });
    }

    try {
        const state = WORKSPACE_MANAGER.removeWorkspace(workspacePath);
        res.json({ success: true, ...state });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

app.post('/api/workspaces/select', (req, res) => {
    const { path: workspacePath } = req.body || {};
    if (!workspacePath) {
        return res.status(400).json({ success: false, error: 'Workspace path is required' });
    }

    try {
        const state = WORKSPACE_MANAGER.setActiveWorkspace(workspacePath);
        res.json({ success: true, ...state });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

// List directory contents
app.get('/api/files', (req, res) => {
    const requestedPath = req.query.path || '';

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, requestedPath);
        const entries = fs.readdirSync(fullPath, { withFileTypes: true });
        const files = entries.map(entry => ({
            name: entry.name,
            type: entry.isDirectory() ? 'directory' : 'file',
            path: path.join(requestedPath, entry.name)
        }));
        res.json({ success: true, files, currentPath: requestedPath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Read file content
app.get('/api/file/read', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) {
        return res.status(400).json({ success: false, error: 'Path is required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, filePath);
        const content = fs.readFileSync(fullPath, 'utf-8');
        res.json({ success: true, content, path: filePath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Stream raw file content (used for images/binary preview)
app.get('/api/file/raw', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) {
        return res.status(400).json({ success: false, error: 'Path is required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, filePath);
        if (!fs.existsSync(fullPath)) {
            return res.status(404).json({ success: false, error: 'File not found' });
        }

        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) {
            return res.status(400).json({ success: false, error: 'Path is not a file' });
        }

        res.sendFile(fullPath);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Write file content
app.post('/api/file/write', (req, res) => {
    const { path: filePath, content } = req.body;
    if (!filePath || content === undefined) {
        return res.status(400).json({ success: false, error: 'Path and content are required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, filePath);

        // Ensure directory exists
        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        fs.writeFileSync(fullPath, content, 'utf-8');
        res.json({ success: true, path: filePath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Create new file
app.post('/api/file/create', (req, res) => {
    const { path: filePath, content = '' } = req.body;
    if (!filePath) {
        return res.status(400).json({ success: false, error: 'Path is required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, filePath);
        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        fs.writeFileSync(fullPath, content, 'utf-8');
        res.json({ success: true, path: filePath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Create new directory
app.post('/api/file/mkdir', (req, res) => {
    const { path: dirPath } = req.body || {};
    if (!dirPath) {
        return res.status(400).json({ success: false, error: 'Path is required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, dirPath);
        if (fs.existsSync(fullPath) && !fs.statSync(fullPath).isDirectory()) {
            return res.status(400).json({ success: false, error: 'A file already exists at that path' });
        }
        fs.mkdirSync(fullPath, { recursive: true });
        res.json({ success: true, path: dirPath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Rename or move a file/directory
app.post('/api/file/rename', (req, res) => {
    const { oldPath, newPath } = req.body || {};
    if (!oldPath || !newPath) {
        return res.status(400).json({ success: false, error: 'oldPath and newPath are required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const sourcePath = resolveWorkspacePath(workspace, oldPath);
        const targetPath = resolveWorkspacePath(workspace, newPath);

        if (!fs.existsSync(sourcePath)) {
            return res.status(404).json({ success: false, error: 'Source path not found' });
        }
        if (fs.existsSync(targetPath)) {
            return res.status(409).json({ success: false, error: 'Target path already exists' });
        }

        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.renameSync(sourcePath, targetPath);
        res.json({ success: true, oldPath, newPath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Delete file
app.delete('/api/file', (req, res) => {
    const filePath = req.query.path;
    if (!filePath) {
        return res.status(400).json({ success: false, error: 'Path is required' });
    }

    try {
        const workspace = resolveRequestedWorkspace(req);
        const fullPath = resolveWorkspacePath(workspace, filePath);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
        } else {
            fs.unlinkSync(fullPath);
        }
        res.json({ success: true, path: filePath, workspace });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============== Command Execution APIs ==============

// Execute shell command
app.post('/api/exec', (req, res) => {
    const { command, workspace } = req.body;
    if (!command) {
        return res.status(400).json({ success: false, error: 'Command is required' });
    }

    try {
        const workspaceRoot = WORKSPACE_MANAGER.resolveTrustedWorkspace(workspace || '');
        exec(command, { cwd: workspaceRoot, timeout: 30000 }, (error, stdout, stderr) => {
            if (error) {
                return res.json({ success: false, error: error.message, stderr, workspace: workspaceRoot });
            }
            res.json({ success: true, stdout, stderr, workspace: workspaceRoot });
        });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

// Memory graph for Obsidian-style knowledge visualization
app.get('/api/memory/graph', (req, res) => {
    try {
        const workspace = resolveRequestedWorkspace(req);
        const graph = buildMemoryGraph(workspace);
        res.json({ success: true, workspace, ...graph });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============== Session APIs ==============

// Get list of sessions from OpenClaw
app.get('/api/sessions', (req, res) => {
    const fs = require('fs');
    const path = require('path');

    try {
        if (!fs.existsSync(AGENTS_DIR)) {
            return res.json({ success: false, error: 'Agents directory not found' });
        }

        const entries = fs.readdirSync(AGENTS_DIR, { withFileTypes: true });
        let allSessions = [];

        for (const entry of entries) {
            if (entry.isDirectory()) {
                const sessionsFile = path.join(AGENTS_DIR, entry.name, 'sessions', 'sessions.json');
                if (fs.existsSync(sessionsFile)) {
                    const data = JSON.parse(fs.readFileSync(sessionsFile, 'utf-8'));
                    Object.keys(data).forEach(sessionKey => {
                        const session = data[sessionKey];
                        const sessionFile = session.sessionFile || '';
                        allSessions.push({
                            key: sessionKey,
                            id: session.sessionId,
                            channel: session.lastChannel || 'unknown',
                            updatedAt: session.updatedAt,
                            origin: session.origin ? `${session.origin.provider}:${session.origin.from}` : sessionKey,
                            label: formatSessionLabel(sessionKey, session),
                            hasTranscript: Boolean(sessionFile && fs.existsSync(sessionFile)),
                            isMain: sessionKey === 'agent:main:main'
                        });
                    });
                }
            }
        }

        // Sort by updated time (most recent first)
        allSessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

        res.json({ success: true, sessions: allSessions });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Get messages for a specific session
app.get('/api/session/messages', (req, res) => {
    const fs = require('fs');
    const path = require('path');
    const readline = require('readline');

    const { sessionKey } = req.query;
    if (!sessionKey) {
        return res.status(400).json({ success: false, error: 'sessionKey is required' });
    }

    let sessionFilePath = null;

    // Find the session file
    try {
        const entries = fs.readdirSync(AGENTS_DIR, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory()) {
                const sessionsFile = path.join(AGENTS_DIR, entry.name, 'sessions', 'sessions.json');
                if (fs.existsSync(sessionsFile)) {
                    const data = JSON.parse(fs.readFileSync(sessionsFile, 'utf-8'));
                    if (data[sessionKey] && data[sessionKey].sessionFile) {
                        sessionFilePath = data[sessionKey].sessionFile;
                        break;
                    }
                }
            }
        }

        if (!sessionFilePath || !fs.existsSync(sessionFilePath)) {
            return res.json({ success: true, messages: [], missingTranscript: true });
        }

        const messages = [];
        const fileStream = fs.createReadStream(sessionFilePath);
        const rl = readline.createInterface({ input: fileStream });

        rl.on('line', (line) => {
            try {
                const raw = JSON.parse(line);
                // Extract message from various possible structures
                let msg = raw;
                if (raw.message) msg = raw.message; // Nested in 'message' object
                if (raw.type === 'message') msg = raw.message || raw; // Handle transcript format

                if (msg && msg.role && msg.content) {
                    let content = '';
                    if (typeof msg.content === 'string') {
                        content = msg.content;
                    } else if (Array.isArray(msg.content)) {
                        // Handle content blocks (common in newer API formats)
                        content = msg.content.map(c => {
                            if (c.type === 'text') return c.text || '';
                            if (typeof c === 'string') return c;
                            return JSON.stringify(c);
                        }).join('\n');
                    } else if (typeof msg.content === 'object') {
                        content = JSON.stringify(msg.content);
                    }

                    messages.push({
                        role: msg.role,
                        content: content,
                        timestamp: raw.timestamp || msg.timestamp || msg.createdAt
                    });
                }
            } catch (e) {}
        });

        rl.on('close', () => {
            res.json({ success: true, messages });
        });

        rl.on('error', (err) => {
            res.status(500).json({ success: false, error: err.message });
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============== MCP/Skills APIs ==============

// List available skills
app.get('/api/skills', (req, res) => {
    try {
        const entries = fs.readdirSync(SKILLS_DIR);
        const skills = entries.filter(entry => {
            const skillDir = path.join(SKILLS_DIR, entry);
            return fs.statSync(skillDir).isDirectory() && fs.existsSync(path.join(skillDir, 'SKILL.md'));
        }).map(skill => ({
            name: skill,
            path: path.join(SKILLS_DIR, skill, 'SKILL.md')
        }));
        res.json({ success: true, skills, skillsDir: SKILLS_DIR });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message, skillsDir: SKILLS_DIR });
    }
});

// Get skill info
app.get('/api/skill/:name', (req, res) => {
    const skillName = req.params.name;
    const skillPath = path.join(SKILLS_DIR, skillName, 'SKILL.md');

    try {
        const content = fs.readFileSync(skillPath, 'utf-8');
        res.json({ success: true, name: skillName, content });
    } catch (error) {
        res.status(404).json({ success: false, error: 'Skill not found' });
    }
});

// ============== System APIs ==============

// Get workspace info
app.get('/api/workspace', (req, res) => {
    try {
        const state = WORKSPACE_MANAGER.getState();
        const workspace = resolveRequestedWorkspace(req);
        const stats = fs.statSync(workspace);
        const entries = fs.readdirSync(workspace);
        const activeEntry = state.workspaces.find((entry) => entry.path === workspace);
        res.json({
            success: true,
            workspace,
            activeWorkspace: state.activeWorkspace,
            name: activeEntry?.name || path.basename(workspace) || workspace,
            exists: stats.isDirectory(),
            items: entries.length,
            workspaces: state.workspaces
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

if (require.main === module) {
    app.listen(PORT, HOST, () => {
        console.log(`OpenClaw IDE Backend running on http://${HOST}:${PORT}`);
        console.log(`Active workspace: ${WORKSPACE_MANAGER.getActiveWorkspace()}`);
        console.log(`Workspace state: ${WORKSPACE_MANAGER.statePath}`);
        console.log(`Config: ${CONFIG_PATH}`);
    });
}

module.exports = { app, loadConfig, WORKSPACE_MANAGER, resolveWorkspacePath, buildMemoryGraph };
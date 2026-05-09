# claudilla_web

A lightweight local web UI for an OpenClaw workspace.

`claudilla_web` brings several local tools into a single browser interface:

- a workspace file explorer and editor
- a live OpenClaw chat panel
- an OpenClaw session browser
- an Obsidian-style memory graph built from Markdown notes

This project is meant for **local/private use on your own machine**. It is not a hosted SaaS app and it does not replace OpenClaw or Obsidian. Instead, it provides a convenient web layer on top of your existing local setup.

---

## What this project connects to

### OpenClaw

The UI integrates with a local OpenClaw environment through:

- **workspace files** — the directory you want to browse and edit
- **agents directory** — used to discover sessions and transcripts
- **skills directory** — used to list installed skills
- **gateway WebSocket** — used for live chat streaming

### Obsidian

The memory graph reads Markdown files from folders inside the configured workspace, typically:

- `obsidian-vault/memory`
- `obsidian-vault/index`

The graph scans Markdown notes and connects them through `[[wikilinks]]`.

---

## Requirements

- Node.js 18+
- a working local OpenClaw environment
- a local Obsidian vault inside, or reachable from, your OpenClaw workspace

---

## Quick start

```bash
npm install
cp config.example.json config.json
npm start
```

Or use the helper script to auto-detect a local `.openclaw` setup and populate `config.json` before starting:

```bash
npm install
bash claw_start.sh
```

Then open:

```text
http://localhost:8181/dashboard.html
```

---

## Configuration

This project uses a local `config.json` file.

If you plan to publish this repository, **do not commit your real `config.json`**. It typically contains:

- machine-specific absolute paths
- local gateway settings
- authentication tokens

Recommended approach:

- commit `config.example.json`
- keep your real `config.json` local only

### Example configuration

```json
{
  "server": {
    "port": 8181,
    "host": "0.0.0.0"
  },
  "paths": {
    "workspace": "/Users/yourname/.openclaw/workspace",
    "obsidianMemory": "obsidian-vault/memory",
    "obsidianIndex": "obsidian-vault/index",
    "agentsDir": "/Users/yourname/.openclaw/agents",
    "skillsDir": "/Users/yourname/.openclaw/skills"
  },
  "frontend": {
    "apiBase": "http://localhost:8181",
    "chatStorageKey": "clawdilla-chat-history"
  },
  "gateway": {
    "wsUrl": "ws://127.0.0.1:18789",
    "clientId": "openclaw-control-ui",
    "clientVersion": "1.0.0",
    "authToken": "REPLACE_WITH_YOUR_LOCAL_TOKEN"
  }
}
```

---

## Connecting your local OpenClaw setup

The most important fields are under `paths` and `gateway`.

### 1. Set the workspace root

```json
{
  "paths": {
    "workspace": "/Users/yourname/.openclaw/workspace"
  }
}
```

This controls:

- the file explorer
- file editing
- default execution working directory
- workspace switching defaults

### 2. Point to your OpenClaw sessions

```json
{
  "paths": {
    "agentsDir": "/Users/yourname/.openclaw/agents"
  }
}
```

This allows the UI to load:

- session lists
- transcript-backed message history
- labels and recent activity from session metadata

### 3. Point to your OpenClaw skills

```json
{
  "paths": {
    "skillsDir": "/Users/yourname/.openclaw/skills"
  }
}
```

This is used by the Skills panel and skills API.

### 4. Connect to the local OpenClaw gateway

```json
{
  "gateway": {
    "wsUrl": "ws://127.0.0.1:18789",
    "clientId": "openclaw-control-ui",
    "clientVersion": "1.0.0",
    "authToken": "YOUR_LOCAL_GATEWAY_TOKEN"
  }
}
```

This enables live chat streaming in the browser UI.

If chat does not connect:

1. make sure the OpenClaw gateway is running
2. verify the WebSocket URL and port
3. verify that the auth token matches your local gateway
4. check browser console output and backend logs

---

## Connecting your Obsidian vault

The Obsidian integration is intentionally simple: the UI reads Markdown files from paths relative to the configured workspace.

### Default layout

Inside your OpenClaw workspace:

```text
workspace/
├── obsidian-vault/
│   ├── memory/
│   │   ├── daily/
│   │   ├── concepts/
│   │   └── ...
│   └── index/
│       └── 000-memory-index.md
```

### Related config fields

```json
{
  "paths": {
    "obsidianMemory": "obsidian-vault/memory",
    "obsidianIndex": "obsidian-vault/index"
  }
}
```

These paths are **relative to `paths.workspace`**.

### What the web UI does with these folders

- scans Markdown notes recursively
- builds a memory graph from files in `memory/` and `index/`
- parses `[[wikilinks]]`
- lets you open linked notes from the graph

### If your vault lives somewhere else

You have two practical options.

#### Option A: place or mirror the vault inside the workspace

This is the simplest and safest option.

#### Option B: use a parent workspace that contains both your project files and your Obsidian vault

Example:

```json
{
  "paths": {
    "workspace": "/Users/yourname/Documents/agent-workspace",
    "obsidianMemory": "obsidian-vault/memory",
    "obsidianIndex": "obsidian-vault/index"
  }
}
```

---

## Workspace management

The UI supports multiple saved workspaces.

You can:

- add trusted workspace roots
- switch between them in the sidebar
- browse and edit files inside the active workspace

Workspace state is stored locally in `workspace-state.json` and should usually stay out of git.

---

## Explorer features

Current explorer capabilities:

- browse directories
- open text files and image previews
- edit and save files
- create files
- create folders
- rename files and folders
- delete files and folders

All file operations are restricted to trusted workspace roots.

---

## Session features

Current OpenClaw session capabilities:

- list sessions from local OpenClaw metadata
- search sessions
- switch between sessions
- show transcript-backed history when available
- show `live-only` sessions when no saved transcript exists yet
- stream live chat through the OpenClaw gateway

---

## Privacy notes

Before publishing this repository, make sure you do **not** commit:

- your real `config.json`
- local auth tokens
- `workspace-state.json`
- logs
- `node_modules`
- private project notes such as `HERMES.md`, `AGENTS.md`, `SOUL.md`, and `USER.md`

The included `.gitignore` helps with this, but you should still review `git status` before pushing.

---

## Suggested public repository workflow

```bash
cp config.example.json config.json
# Edit config.json with your own local paths and token
npm install
npm start
```

Before publishing:

```bash
git status
```

Make sure only safe project files are tracked.

---

## Project structure

```text
claudilla_web/
├── dashboard.html
├── server.js
├── workspace-manager.js
├── tests/
├── config.example.json
├── package.json
└── README.md
```

---

## Sharing note

If you publish this project, treat it as a **local dashboard template**. Other users should provide their own:

- OpenClaw workspace
- OpenClaw gateway token
- Obsidian vault paths
- local machine-specific configuration

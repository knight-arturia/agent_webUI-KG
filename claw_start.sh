#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_TEMPLATE="${CONFIG_TEMPLATE:-$SCRIPT_DIR/config.example.json}"
CONFIG_PATH="${CONFIG_PATH:-$SCRIPT_DIR/config.json}"

OPENCLAW_HOME="${OPENCLAW_HOME:-$HOME/.openclaw}"
WORKSPACE_CANDIDATE="${OPENCLAW_WORKSPACE:-$OPENCLAW_HOME/workspace}"
AGENTS_CANDIDATE="${OPENCLAW_AGENTS_DIR:-$OPENCLAW_HOME/agents}"
SKILLS_CANDIDATE="${OPENCLAW_SKILLS_DIR:-$OPENCLAW_HOME/skills}"
GATEWAY_TOKEN_CANDIDATE="${OPENCLAW_GATEWAY_TOKEN:-}"

if [[ ! -f "$CONFIG_TEMPLATE" ]]; then
  echo "config template not found: $CONFIG_TEMPLATE" >&2
  exit 1
fi

if [[ ! -d "$OPENCLAW_HOME" ]]; then
  echo "warning: $OPENCLAW_HOME does not exist. Falling back to default example values where needed." >&2
fi

if [[ -d "$WORKSPACE_CANDIDATE/obsidian-vault/memory" ]]; then
  OBSIDIAN_MEMORY_REL="obsidian-vault/memory"
elif [[ -d "$WORKSPACE_CANDIDATE/memory" ]]; then
  OBSIDIAN_MEMORY_REL="memory"
else
  OBSIDIAN_MEMORY_REL="obsidian-vault/memory"
fi

if [[ -d "$WORKSPACE_CANDIDATE/obsidian-vault/index" ]]; then
  OBSIDIAN_INDEX_REL="obsidian-vault/index"
elif [[ -d "$WORKSPACE_CANDIDATE/index" ]]; then
  OBSIDIAN_INDEX_REL="index"
else
  OBSIDIAN_INDEX_REL="obsidian-vault/index"
fi

if [[ -z "$GATEWAY_TOKEN_CANDIDATE" ]] && [[ -f "$OPENCLAW_HOME/openclaw.json" ]]; then
  GATEWAY_TOKEN_CANDIDATE="$(python3 - <<'PY'
import json
import pathlib

path = pathlib.Path().home() / '.openclaw' / 'openclaw.json'
try:
    data = json.loads(path.read_text())
except Exception:
    print('', end='')
    raise SystemExit

token = ((data.get('gateway') or {}).get('auth') or {}).get('token') or ''
if isinstance(token, str):
    print(token, end='')
PY
)"
fi

export CONFIG_TEMPLATE CONFIG_PATH OPENCLAW_HOME WORKSPACE_CANDIDATE AGENTS_CANDIDATE SKILLS_CANDIDATE OBSIDIAN_MEMORY_REL OBSIDIAN_INDEX_REL GATEWAY_TOKEN_CANDIDATE

python3 <<'PY'
import json
import os
import pathlib
import sys
from urllib.parse import urlparse


def load_json(path_str):
    path = pathlib.Path(path_str)
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text())
    except json.JSONDecodeError as exc:
        print(f"invalid JSON in {path}: {exc}", file=sys.stderr)
        sys.exit(1)


def first_existing(*candidates):
    for candidate in candidates:
        if candidate and pathlib.Path(candidate).exists():
            return candidate
    return next((c for c in candidates if c), "")


def normalize_local_api_base(current_value, port):
    desired = f"http://localhost:{port}"
    if not current_value:
        return desired

    try:
        parsed = urlparse(current_value)
    except Exception:
        return desired

    if parsed.scheme not in {"http", "https"}:
        return desired

    host = (parsed.hostname or "").lower()
    current_port = parsed.port
    if host in {"localhost", "127.0.0.1"} and current_port != port:
        return desired

    return current_value


template_path = pathlib.Path(os.environ["CONFIG_TEMPLATE"])
config_path = pathlib.Path(os.environ["CONFIG_PATH"])

template = load_json(template_path)
current = load_json(config_path)

merged = template.copy()
for key, value in current.items():
    if isinstance(value, dict) and isinstance(merged.get(key), dict):
        merged[key] = {**merged[key], **value}
    else:
        merged[key] = value

merged.setdefault("server", {})
merged.setdefault("paths", {})
merged.setdefault("frontend", {})
merged.setdefault("gateway", {})

workspace = first_existing(
    os.environ.get("WORKSPACE_CANDIDATE", ""),
    merged["paths"].get("workspace", "")
)
agents_dir = first_existing(
    os.environ.get("AGENTS_CANDIDATE", ""),
    merged["paths"].get("agentsDir", "")
)
skills_dir = first_existing(
    os.environ.get("SKILLS_CANDIDATE", ""),
    merged["paths"].get("skillsDir", "")
)

merged["server"]["port"] = merged["server"].get("port", 3000)
merged["server"]["host"] = merged["server"].get("host", "0.0.0.0")

if workspace:
    merged["paths"]["workspace"] = workspace
if agents_dir:
    merged["paths"]["agentsDir"] = agents_dir
if skills_dir:
    merged["paths"]["skillsDir"] = skills_dir

merged["paths"]["obsidianMemory"] = os.environ.get("OBSIDIAN_MEMORY_REL", merged["paths"].get("obsidianMemory", "obsidian-vault/memory"))
merged["paths"]["obsidianIndex"] = os.environ.get("OBSIDIAN_INDEX_REL", merged["paths"].get("obsidianIndex", "obsidian-vault/index"))

port = merged["server"]["port"]
merged["frontend"]["apiBase"] = normalize_local_api_base(merged["frontend"].get("apiBase"), port)
merged["frontend"]["chatStorageKey"] = merged["frontend"].get("chatStorageKey", "clawdilla-chat-history")

merged["gateway"]["wsUrl"] = merged["gateway"].get("wsUrl", "ws://127.0.0.1:18789")
merged["gateway"]["clientId"] = merged["gateway"].get("clientId", "openclaw-control-ui")
merged["gateway"]["clientVersion"] = merged["gateway"].get("clientVersion", "1.0.0")
existing_auth_token = (merged["gateway"].get("authToken") or "").strip()
discovered_auth_token = (os.environ.get("GATEWAY_TOKEN_CANDIDATE") or "").strip()
invalid_markers = {"", "REPLACE_WITH_YOUR_LOCAL_TOKEN", "__OPENCLAW_REDACTED__"}
if existing_auth_token not in invalid_markers:
    merged["gateway"]["authToken"] = existing_auth_token
elif discovered_auth_token not in invalid_markers:
    merged["gateway"]["authToken"] = discovered_auth_token
else:
    merged["gateway"]["authToken"] = "REPLACE_WITH_YOUR_LOCAL_TOKEN"

config_path.write_text(json.dumps(merged, indent=2) + "\n")

print(f"Wrote {config_path}")
print(f"  workspace: {merged['paths'].get('workspace', '')}")
print(f"  agentsDir: {merged['paths'].get('agentsDir', '')}")
print(f"  skillsDir: {merged['paths'].get('skillsDir', '')}")
print(f"  obsidianMemory: {merged['paths'].get('obsidianMemory', '')}")
print(f"  obsidianIndex: {merged['paths'].get('obsidianIndex', '')}")
print(f"  apiBase: {merged['frontend'].get('apiBase', '')}")

auth_token = merged["gateway"].get("authToken", "")
if not auth_token or auth_token == "REPLACE_WITH_YOUR_LOCAL_TOKEN":
    print("  authToken: still placeholder; set OPENCLAW_GATEWAY_TOKEN or configure gateway.auth.token before using live chat")
elif auth_token == (os.environ.get("GATEWAY_TOKEN_CANDIDATE") or "").strip():
    print("  authToken: loaded from local OpenClaw config/env")
else:
    print("  authToken: preserved from existing config")
PY

START_SERVER="${START_SERVER:-1}"

if [[ "$START_SERVER" != "0" ]]; then
  echo "Starting agent_webUI-KG..."
  exec npm start
fi

echo "START_SERVER=0, skipping npm start."

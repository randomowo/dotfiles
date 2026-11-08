"""Render the Codex footer through a local MCP stdio server."""

import json
import re
import subprocess
import sys


URI = "ui://dotfiles-statusline/footer"
STATE_KEY = "com.openai/codex-statusline-state"
TOOL = {
    "name": "statusline",
    "title": "Model, context and jj",
    "description": "Display a context bar and jj working-copy summary.",
    "inputSchema": {"type": "object", "properties": {}},
    "_meta": {"openai/ui": {"entrypoints": [{"type": "statusline", "resourceUri": URI}]}},
}


def text(value, color):
    return {"type": "text", "props": {"color": color, "maxLines": 1}, "children": [value]}


def jj(cwd, *args):
    try:
        result = subprocess.run(
            ["jj", "--ignore-working-copy", "--no-pager", "--color=never", *args],
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=0.5,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return result.stdout.strip()


def render(state):
    thread = state.get("thread", {})
    model = thread.get("model", {})
    label = model.get("display_name") or "Codex"
    if effort := model.get("reasoning_level"):
        label = f"{label} ({effort})"
    fields = [text(label, "status-model")]

    percent = thread.get("usage", {}).get("context", {}).get("used_percentage")
    if percent is not None:
        percent = min(100, max(0, percent))
        filled = round(percent / 10)
        bar = "█" * filled + "░" * (10 - filled)
        fields.extend([text("│", "status-metadata"), text(f"{bar} {percent:g}%", "status-usage")])

    if cwd := thread.get("workspace", {}).get("cwd"):
        revision = jj(
            cwd, "log", "--no-graph", "-r", "@", "-T",
            'change_id.shortest(8) ++ "\\n" ++ '
            'coalesce(bookmarks, parents.map(|p| p.bookmarks()).join(" ")) ++ "\\n" ++ '
            'commit_id.short()',
        ).splitlines()
        if len(revision) == 3:
            change, bookmarks, commit = revision
            fields.append({"type": "spacer"})
            stat = jj(cwd, "diff", "--stat").splitlines()
            if stat and (counts := re.findall(r"(\d+) (insertion|deletion)", stat[-1])):
                summary = " ".join(("+" if kind == "insertion" else "−") + n for n, kind in counts)
                fields.extend([text(summary, "status-metadata"), text("│", "status-metadata")])
            if bookmarks.strip():
                fields.extend([text(bookmarks, "yellow"), text("│", "status-metadata")])
            fields.append(text(f"{change} {commit[:8]}", "status-branch"))

    return {"type": "row", "props": {"gap": 1, "rowGap": 0, "wrap": "wrap"}, "children": fields}


def respond(method, params):
    match method:
        case "initialize":
            return {
                "protocolVersion": "2025-06-18",
                "capabilities": {"tools": {}, "resources": {}},
                "serverInfo": {"name": "dotfiles-statusline", "version": "1.0"},
            }
        case "ping":
            return {}
        case "tools/list":
            return {"tools": [TOOL]}
        case "tools/call" if params.get("name") == TOOL["name"]:
            return {"content": [{"type": "text", "text": URI}]}
        case "resources/list":
            return {"resources": [{"name": "footer", "uri": URI, "mimeType": "application/json"}]}
        case "resources/templates/list":
            return {"resourceTemplates": []}
        case "resources/read" if params.get("uri") == URI:
            state = params.get("_meta", {}).get(STATE_KEY, {})
            return {"contents": [{
                "uri": URI,
                "mimeType": "application/json",
                "text": json.dumps(render(state), ensure_ascii=False),
            }]}
        case _:
            raise KeyError(method)


for line in sys.stdin:
    reply = {"jsonrpc": "2.0", "id": None}
    try:
        request = json.loads(line)
        if "id" not in request:
            continue
        reply["id"] = request["id"]
        reply["result"] = respond(request["method"], request.get("params", {}))
    except json.JSONDecodeError:
        reply["error"] = {"code": -32700, "message": "Parse error"}
    except KeyError:
        reply["error"] = {"code": -32601, "message": "Method not found"}
    except (AttributeError, TypeError, ValueError):
        reply["error"] = {"code": -32602, "message": "Invalid parameters"}
    print(json.dumps(reply), flush=True)

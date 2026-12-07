# Gemini Codex Handoff

**Talk to Gemini. Let local Codex implement. Review before applying.**

An authenticated MCP bridge from the **Gemini desktop app** to your local **Codex** installation. Gemini handles planning, questions and review; Codex works in a separate Git worktree and returns progress, results and a diff.

[简体中文](README.zh-CN.md) · [Connection guide](docs/connect-gemini.md) · [Security and data](SECURITY.md) · [MIT license](LICENSE)

> Early local version, tested on Windows. A live Gemini web conversation successfully dispatched a read-only task to local Codex through HTTPS and OAuth, then retrieved its result. The desktop app's connection entry point was also verified. See [validation status](docs/validation.md) for the exact coverage and remaining limits.

```mermaid
flowchart LR
    You --> Gemini[Gemini desktop app]
    Gemini -->|HTTPS + OAuth| Bridge[Local MCP bridge]
    Bridge --> Codex[Local Codex]
    Codex --> Worktree[Isolated Git worktree]
    Worktree -->|Result + diff| Gemini
    Gemini -->|Review / revise / apply| Bridge
```

## Why this exists

A Gemini conversation can plan a change, but implementing it in a local repository needs an execution path. This project connects the two with a review loop:

1. Choose a registered project, a Codex model and its reasoning effort.
2. Ask Codex to analyze or implement. New tasks return an ID immediately.
3. Read progress and the final diff without waiting on one long HTTP request.
4. Request revisions in the same Codex conversation and worktree.
5. Apply the reviewed patch to your original working tree, or discard it.

| Capability | Behavior |
| --- | --- |
| Per-task model selection | Reads the installed CLI's catalog; requires explicit model and effort on new tasks |
| Consistent revisions | Inherits the task's selection and resumes its Codex conversation |
| Isolated edits | Starts from committed Git HEAD; changes reach the original working tree only through apply |
| Large-diff review | Paginates the diff through MCP, without exposing arbitrary file reads |
| Windows cancellation | Uses the engine's request-file cancellation protocol |
| Retry handling | Duplicate request IDs reuse the task; conflicting arguments are rejected |
| Controlled project selection | Local CLI registers whole repository roots; remote callers select project names |
| OAuth authorization | PKCE, local approval, expiring tokens, refresh rotation and revocation |

## Requirements

- Node.js **22.13+** and Git.
- A local Codex installation with a working login. Run `codex --version` and verify Codex works on its own.
- A Gemini app/account with **Create custom app** or **Gemini Apps Developer Mode** and remote MCP support. Availability varies by account and client version.
- A **public HTTPS endpoint** forwarding to the local bridge for a live Gemini connection. A loopback-only server is enough for local tests.
- A Git repository with at least one commit for each registered project.

Gemini CLI and Antigravity are not required. This version implements **Gemini → Codex**. The bidirectional Antigravity integration remains a separate project.

## Quick start

Run in PowerShell, Terminal or another shell, from the directory where you keep your projects:

```powershell
git clone https://github.com/ule0p/gemini-codex-handoff.git
cd gemini-codex-handoff
npm ci
node bin/handoff.js project add my-app E:\projects\my-app
node bin/handoff.js models
node bin/handoff.js serve
```

This starts an authenticated server at `http://127.0.0.1:43187`. No tunnel starts automatically. The default data directory is **`.local/` inside this checkout**, so a checkout on E: keeps the bridge database, logs and worktrees on E:. Codex keeps using its own existing login and storage location.

Use `--home <directory>` on every command, or set `GEMINI_CODEX_HOME`, to change the data directory. A project path must be the complete repository root, not a subdirectory. Local changes that have not been committed are not copied into a new isolated worktree.

## Connect the Gemini app

1. Forward a public HTTPS origin to `http://127.0.0.1:43187` using a reverse proxy or tunnel you control.
2. Start the bridge with its externally reachable origin:

   ```powershell
   node bin/handoff.js serve --public-url https://your-bridge.example
   ```

3. In Gemini, open **Settings → Personal intelligence → Connected apps → Create custom app**, or use its [Developer Mode](https://gemini.google.com/devmode).
4. Enter `https://your-bridge.example/mcp`. The server supports OAuth Dynamic Client Registration; no API key goes into the URL.
5. Review the requested access. On the authorization page, approve the displayed request **on the computer running the bridge**, then click Continue:

   ```powershell
   node bin/handoff.js auth pending
   node bin/handoff.js auth approve <request-id>
   ```

6. Save the connected app as **Gemini Codex Handoff**. Verify its tool list before running a task.

See the [connection guide](docs/connect-gemini.md) for temporary tunnels and troubleshooting. Google requires a publicly reachable HTTPS MCP endpoint for this integration; see the [official developer guide](https://developers.google.com/connected-apps/mcp/dev-mode/usage).

## Try it

In Gemini, mention your connected app and say:

> Use Gemini Codex Handoff to inspect the `my-app` project. First show the available Codex models and reasoning levels and let me choose. After I choose, run a read-only task and report its actual result.

For implementation:

> Ask Codex to implement the agreed plan in an isolated worktree. Review the result and diff. If it needs changes, continue the same task with the same model and effort. Show me the reviewed result before applying it.

Model-selection instructions are served through MCP on initialization, so they are available in new Gemini conversations whenever this connected app is enabled. The server rejects dispatches without both fields; the instruction to ask the user is still carried out by Gemini.

## Tools

| Tool | Purpose |
| --- | --- |
| `project_list` | List locally registered repositories |
| `codex_models` | List CLI models and supported reasoning efforts |
| `ask_codex` | Start read-only analysis or isolated implementation |
| `task_wait` | Return progress or completion, waiting up to 20 seconds |
| `task_list` | List accessible Gemini tasks |
| `task_diff` | Read a finished task's recorded diff in pages |
| `task_followup` | Resume the same conversation and worktree |
| `task_apply` | Apply reviewed changes without committing or pushing |
| `task_discard` | Delete an isolated worktree and its edits |
| `task_cancel` | Request cancellation and report its state |

Mutations other than cancellation take a `request_id`. Use a new ID for each operation and reuse it with identical arguments only on retries. The engine limits concurrent Codex tasks to four and review rounds to five before asking to extend the loop.

## Development

```powershell
npm test
# Optional: uses your real Codex login and quota; explicitly select a model/effort.
node scripts/smoke-local.js --model <available-model> --effort <supported-effort>
```

The automated suite uses a fake Codex process and exercises real HTTP, OAuth, SQLite, Git worktrees, cancellation and review operations. The smoke script makes a real read-only Codex request through authenticated **local** HTTP; it does not connect your Gemini account or start a public tunnel.

## Design and limits

- Stateless Streamable HTTP with JSON responses avoids long-lived SSE connections. Work continues in detached local runners.
- OAuth grants access to all projects registered in this bridge. Approve only clients you recognize. Removing a project hides its tasks but does not cancel work already running.
- Project selection and Git worktrees are **not a complete operating-system sandbox**. Codex uses its own read-only/workspace-write sandbox and existing local configuration. See [SECURITY.md](SECURITY.md).
- A tunnel provider can see traffic at its HTTPS termination. Keep the authorization database and `.local/` private. This is a single-user local bridge, not a multi-tenant hosted service.
- Restarting a temporary tunnel usually changes its URL; restart the bridge with the new public origin and reconnect Gemini. For regular use, use a stable domain.

## Credits

The execution engine is a pinned dependency on [Codex Antigravity Handoff](https://github.com/ule0p/codex-antigravity-handoff), derived from [RealFoye/codex-antigravity-duet](https://github.com/RealFoye/codex-antigravity-duet). This repository adds the remote MCP transport, local OAuth approval and Gemini workflow. Upstream licenses and attribution are preserved in [NOTICE](NOTICE).

Independent community project; not affiliated with Google or OpenAI.

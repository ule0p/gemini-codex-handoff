# Validation status

Checked on Windows with Node.js 24.14.0 on 2026-12-07.

Published GitHub CI also passed on 2026-12-08 (Asia/Shanghai): [Windows and Ubuntu, Node.js 22 and 24](https://github.com/ule0p/gemini-codex-handoff/actions/runs/47871166720).

| Layer | Result |
| --- | --- |
| Dependency installation | Installed successfully from the lockfile dependencies; engine pinned to commit `08b48082cfe6b8b443d76c6cffd627753bcb453b` |
| Automated tests | 5 passing tests covering OAuth approval/PKCE/replay, refresh rotation/revocation, redirect restrictions, real HTTP-to-fake-Codex review workflow, and public URL validation |
| Windows workflow | Verified Unicode/space-containing paths, Git worktree isolation, duplicate requests, same-thread revision with inherited model/effort, diff pagination, apply, discard, cancellation and project removal |
| Real local Codex | Passed authenticated loopback MCP → Codex → final response, using `gpt-6.2-sol` / `low` in a dedicated read-only demo repository |
| Gemini Windows app | Inspected official Gemini for Windows 1.24.1; custom remote MCP URL and optional OAuth client fields are present |
| Public HTTPS connection | Passed through an authorized Cloudflare Quick Tunnel: OAuth discovery, local approval, authorization-code exchange, MCP initialization and discovery of all ten tools |
| Live Gemini dispatch | Passed from Gemini's web conversation UI after connecting the same account through the desktop app's authorization flow; `project_list`, `codex_models`, `ask_codex` and `task_wait` completed successfully |
| Native desktop dispatch | The Windows app's connection entry point was inspected; the completed dispatch was initiated in the browser, not independently repeated in the native window |
| GitHub Actions | All four Windows/Ubuntu × Node.js 22/24 jobs passed dependency installation and the automated suite; real Gemini/Codex acceptance remains a Windows-only check |

## Live acceptance result

Gemini dispatched task `t_ec2089b6` to a dedicated demo repository using **`gpt-6.2-sol` / `low`** in **read-only** mode. Its tool permission was approved for that invocation only. Codex completed in **28 seconds**, and Gemini retrieved and displayed the actual result:

```text
# Gemini Codex Handoff demo
GEMINI_HANDOFF_E2E_OK_20261207
```

The local task database reported `done` with the same model and effort, and `git status --short` in the demo repository was empty afterward. This verifies live dispatch and result retrieval. The isolation, revision and apply workflow was tested with the automated fake-Codex fixture; it was not repeated as a live Gemini write task.

The temporary tunnel and account connection were created with explicit user authorization. Installation and tests never start a public endpoint automatically. A successful connection on this account does not guarantee availability on every Gemini account or client version. Temporary tunnel URLs and OAuth credentials are excluded from this repository.

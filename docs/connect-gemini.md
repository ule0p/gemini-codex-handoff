# Connect Gemini desktop to local Codex

The Gemini app connects to a **remote HTTPS MCP endpoint**. It does not launch a local stdio MCP executable. This project keeps Codex on your machine and supplies the authenticated HTTP endpoint.

Google's [MCP integration guide](https://developers.google.com/connected-apps/mcp) and [Developer Mode instructions](https://developers.google.com/connected-apps/mcp/dev-mode/usage) describe the current connection flow. UI names and availability vary by account. The Windows 1.24.1 app inspected during development exposed **Settings → Personal intelligence → Connected apps → Create custom app** with an HTTPS URL field.

## 1. Validate locally

```powershell
npm ci
npm test
node bin/handoff.js models
# Optional real Codex request using a dedicated demo repository:
node scripts/smoke-local.js --model <available-model> --effort <supported-effort>
node bin/handoff.js project list
```

The smoke script creates/registers `demo` under the bridge data directory and runs a read-only request through local OAuth and HTTP. It does not connect the Gemini app. Automated tests use a fake Codex and do not spend model quota.

## 2. Supply HTTPS

Use a stable reverse proxy/tunnel you control for daily use. For a temporary development connection, [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) supply a random HTTPS URL without a Cloudflare account. Creating a tunnel makes the bridge's HTTP endpoint internet-accessible; MCP tools remain protected by OAuth and local approval.

Download `cloudflared` from [Cloudflare's official downloads](https://developers.cloudflare.com/tunnel/downloads/). In a terminal:

```powershell
cloudflared tunnel --url http://127.0.0.1:43187
```

If the network blocks QUIC/UDP, add `--protocol http2` to use TCP. This was the transport used in the Windows live acceptance test.

Record the generated `https://...trycloudflare.com` **origin**. In another terminal, from this checkout:

```powershell
node bin/handoff.js serve --public-url https://your-generated-name.trycloudflare.com
```

If a loopback test server is already using port 43187, stop it before starting this command. `--public-url` is the origin, without `/mcp`; the URL entered into Gemini includes `/mcp`.

The bridge uses JSON responses on Streamable HTTP, so it does not require the SSE transport that Quick Tunnels do not support. Quick Tunnels have no availability guarantee and their hostnames change on restart. An interactive email/OTP wall in front of MCP will block Gemini's server-to-server requests; the bridge supplies OAuth authentication itself. Do not disable bridge authentication to work around a connection problem.

## 3. Connect and approve

1. Open **Create custom app** in Gemini, or its [Developer Mode](https://gemini.google.com/devmode).
2. Enter `https://your-generated-name.trycloudflare.com/mcp`.
3. Leave optional client ID/secret fields blank for Dynamic Client Registration. The server advertises the OAuth endpoints through standard metadata.
4. Read Gemini's access confirmation. Start the connection only if you intend to let this app ask your local Codex to work on the registered repositories.
5. The browser opens a **Gemini Codex Handoff** authorization page. On the local computer, inspect and approve the matching request:

   ```powershell
   node bin/handoff.js auth pending
   node bin/handoff.js auth approve <request-id>
   ```

6. Return to that page and click **Continue after local approval**. Requests expire in 10 minutes; if expired, restart the connection.
7. Save the connected app as **Gemini Codex Handoff** and confirm its ten tools appear.
8. In a new Gemini conversation, mention the app and ask for `project_list` and `codex_models` first. Choose a model and effort, then run a read-only request in the demo project. Check the returned task's actual status.

If using a non-default data directory, pass the same `--home` argument to **all** local commands.

## 4. Stop or revoke

Stop the tunnel process to remove public reachability. Stop the bridge with Ctrl+C in its terminal. Neither action cancels detached Codex tasks; use `task_cancel` and confirm its result before stopping the bridge if cancellation is intended.

```powershell
node bin/handoff.js auth revoke-all
node bin/handoff.js project remove demo
```

Revocation invalidates OAuth credentials. Removing a project removes its remote visibility, not its files. A new tunnel origin requires restarting the bridge with that origin and reconnecting Gemini because authorization is bound to the endpoint.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No custom-app option | The current Gemini client/account may not expose remote MCP; check Developer Mode availability |
| Gemini rejects `http://` | It requires public HTTPS, even when the UI is a desktop app |
| OAuth metadata has a localhost URL | Restart with the actual `--public-url` |
| Unauthenticated `/mcp` returns 401 | Expected; follow OAuth rather than removing authentication |
| `Invalid Host header` | The public hostname must match `--public-url`; avoid rewriting Host to an unrelated name |
| Approval page still waits | Verify request ID and use the same data directory as the running server |
| Model list empty | Run Codex under your real signed-in user; ensure its CLI and home directory are accessible |
| Task remains running | Inspect `task_wait` progress or `node bin/handoff.js tasks`; a pending HTTP poll is not a failed task |
| Apply conflict | Keep the worktree, review local changes and request a revision or resolve the conflict |
| Existing task hidden | Its project may have been removed or its registered path changed |

This guide documents the supported setup, not a claim that every Gemini account exposes it. See [validation status](validation.md).

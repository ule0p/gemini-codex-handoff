# Security and data

This is a single-user bridge on a trusted computer. It connects an external AI application to a local coding agent. Review that access before publishing an endpoint or approving a client.

## Authorization boundary

- The HTTP process binds to **127.0.0.1**. Publishing it through HTTPS is a separate deployment step.
- MCP calls require a bearer access token for this server's resource URL and `codex` scope. Merely registering an OAuth client does not grant access.
- Each authorization request needs approval through the **local CLI**. There is no HTTP endpoint that can approve it. Check the client name and callback URL; client names are self-declared and are not proof of identity.
- Authorization uses PKCE S256. Requests expire after 10 minutes and one-use authorization codes after 2 minutes. Access tokens expire after 1 hour; refresh tokens after 30 days and rotate on use. Token hashes are stored in SQLite. OAuth client metadata and confidential-client secrets are stored locally in the private data directory.
- A grant covers **all projects currently registered with this bridge**. Do not use the same bridge instance for unrelated users. Register only repositories you intend to make available.
- `auth revoke-all` deletes all grants, pending requests and OAuth registrations. Gemini must reconnect. It does **not** stop Codex tasks that are already running.

## Execution boundary

Remote tools accept project names and task IDs, not arbitrary `cwd` values or arbitrary file-read paths. Registration requires the whole repository root because Git patches are applied at that root. Paths are canonicalized again when tasks are accessed. Removing a project hides its historical tasks from the remote tools.

Code changes run in a detached Git worktree created from committed HEAD. Applying a patch modifies the original working tree, without staging, committing or pushing. Discarding deletes the worktree's uncommitted edits. Conflicts preserve the worktree for review.

**A Git worktree is not an OS sandbox.** The execution engine requests Codex's `read-only` or `workspace-write` sandbox with escalation approvals disabled. Actual filesystem and tool access depends on the installed Codex version, operating system and existing Codex configuration. Read-only access may extend beyond the working directory. This adapter does not override all configured MCP tools or local instructions. Do not approve a client you would not trust to ask your local Codex to work.

Tool annotations identify destructive operations. They are hints to the Gemini client; the adapter cannot prove that a natural-language user has approved a model choice, an apply, or a discard. Its MCP instructions tell Gemini to obtain the necessary choice and approval. The server enforces that new tasks have explicit model and effort fields.

## Data flow and storage

Gemini sends task prompts and receives project paths, progress, results and diffs. Codex sends model requests through its existing OpenAI login/provider. A reverse proxy or tunnel provider can see traffic at its TLS termination. This is not a purely offline workflow.

The default `.local/` directory contains configuration, OAuth state, model cache, task database, logs, patches and worktrees. Keep this directory accessible only to the intended local user, and never commit or publish it. It is excluded by `.gitignore`. Codex's existing login/session storage remains in its original location.

The service does not log HTTP bearer tokens. Do not put credentials into prompts, URLs, GitHub issues, screenshots or checked-in configuration. For a stable deployment, use a maintained HTTPS reverse proxy with a stable origin and normal access controls. A temporary tunnel is intended for development.

## Reporting

Before sharing an issue, remove prompts, source code, account information and credentials from logs. Include the Node version, OS, bridge version, tool name and a minimal reproduction using a disposable repository. Do not publish a live tunnel URL or an OAuth database.

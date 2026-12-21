# Changelog

All notable changes to Kiste. Versions follow [Semantic Versioning](https://semver.org/); until 1.0.0 a minor version may
contain breaking changes, which are listed first. Entries are drafted from the [Conventional Commits](https://www.conventionalcommits.org/)
on `main` with `pnpm changelog draft <version>` and then edited by hand ([releasing](docs/releasing.md)).

## [0.1.0] - unreleased

The first public release. Kiste was developed in a private repository before; this section summarises that history
instead of listing its commits.

### Features

- **Assets and versions:** immutable versions with provenance (prompt, seed, tool, workflow), metadata read from PNG
  (ComfyUI, A1111), glTF and OBJ, thumbnails and agent-supplied renditions, version comparison, sprite sheets as
  flipbooks, agent self-checks per version.
- **Viewers:** images, 3D (glTF/GLB, OBJ, STL, others through a preview rendition), video, audio with waveform, and text,
  Markdown, JSON, YAML and Godot scenes with syntax highlighting.
- **Candidate sets:** the variants of a generation run side by side; the agent's favorite becomes the current version
  at once, a human later confirms, takes another candidate, keeps several or rejects all with reasons. Raw-material sets
  for assets an agent builds from a candidate.
- **Review:** comment threads with Markdown, @mentions and anchors, version status (agents set draft and review, humans
  approve and reject), the cast of a project and the pass through what is new since the last one.
- **Consumers:** `kiste.json` in a game repository records which versions it uses (`kiste init`, `pull`, `sync`);
  assets marked as needed outside the game; a trash with a deadline and deletion suggestions.
- **Agents:** a REST API with OpenAPI and an MIT-licensed TypeScript client (`packages/api`), a single-file CLI served by
  the server (`/cli/kiste.mjs`), and an MCP server (Streamable HTTP).
- **Web UI:** the "Kasten" design with a stage for the content, library with search and filters, phone layout, English
  and German, light and dark.
- **Accounts:** users with roles per project, agent tokens, guest links, audit log; one Docker image with SQLite and
  local file storage.

### Fixes

Findings of the security review before publishing (#8):

- **cli:** never take a dangerous local file name from the server on `pull`, ask for `--yes` before `sync` or `init`
  empties usage lists, show every invisible character in output, and never run a git binary from the repository on
  Windows (#44).
- Keep the job worker alive after a database error, mark threads the server writes so agents treat user text as data,
  and update vulnerable dependencies (#45).
- **server:** keep the presign key out of the database and bind admin grants to the admin token, page version lists and
  cap metadata and provenance, bind resumable uploads to their creator (#46).
- **server:** limit request bodies per route, bound MCP JSON-RPC batches, authorize again after reading a body, close
  the gap between a login in flight and a password change, cap password hashing, and refuse configuration traps (#47).
- **core:** bound the cost of parsing: linear-time prompt and model parsers, caps on decompressed PNG text and decoded
  pixels, file parsing in a separate process that can be stopped, bounded comments and nested metadata (#48).
- Serve stored files safely (inline only for an allowlist, never as script or style), keep the MIME type per file
  reference, freeze guest links on what they showed when created, and protect and audit the renditions of judged
  versions (#49).
- **cli:** keep one token per server and send `KISTE_TOKEN` only to `KISTE_SERVER`, never to a `--server` naming
  another server; an old single login is read as the login for its server (#39).
- **server:** a personal token approves, rejects and decides candidate sets only with the new scope `verdict`, which is
  never preselected and which agent tokens cannot have; without it `/mcp` offers `set_status` only with `draft` and
  `review` (#35). **Existing tokens do not have `verdict`**: create a new token if one should judge.
- **server:** presigned URLs issued in the web UI are bound to that session and end when it ends (signing out, password
  change, disabling); URLs issued before the update stop working once (#38).
- **server:** changing your own password revokes an open reset link, signing in ends the session of the cookie it
  replaces, and disabling a person revokes the open invitations they issued (#42).
- **server:** the audit log names the assets that left the game when a usage list is shortened, emptied or signed off
  (#36). The login lock stays per handle; the admin token is the documented way back in (#40).

### Changes

- The publishable packages are named `@quirkfish/kiste` (the CLI, command `kiste`) and `@quirkfish/kiste-api` (the API
  client): the npm name `kiste` and the scope `@kiste` belong to others. The internal packages keep `@kiste/*` (#55).

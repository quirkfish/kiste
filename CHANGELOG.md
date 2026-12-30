# Changelog

All notable changes to Kiste. Versions follow [Semantic Versioning](https://semver.org/); until 1.0.0 a minor version may
contain breaking changes, which are listed first. Entries are drafted from the [Conventional Commits](https://www.conventionalcommits.org/)
on `main` with `pnpm changelog draft <version>` and then edited by hand ([releasing](docs/releasing.md)).

## [0.4.0] - 2026-12-30

### Breaking changes

- Kiste no longer generates an admin token on first start. A new Kiste is set up with a setup code or a link that
  contains it (`docker compose exec kiste node src/setup.ts --url <address>`). An admin token you have configured, or one
  an older version generated, keeps working.
- `docker-compose.yml` no longer sets `KISTE_PUBLIC_URL`, and all settings now go into `.env`. **Take over the new file
  when you upgrade**, otherwise nothing of this applies to you:
  [From 0.3 or older](docs/operations.md#from-03-or-older).

### Features

- An AI agent can set up Kiste: give it one sentence from the [README](README.md#quick-start), and it installs Kiste,
  connects itself and hands you a link to create your account ([instructions for agents](docs/agent-setup.md)).
- Kiste works at every address you open it at, also by IP address over plain `http`. `KISTE_PUBLIC_URL` is only needed
  behind a reverse proxy.
- **Connect agent** (start page, Administration → Agents): one dialog creates the agent and its token, shows one text to
  paste into Claude Code, Codex or another agent, and says when it has been in touch.
- Setup and invitations suggest the username from the name and show it with an `@`.
- The ports of `docker-compose.yml` can be set in `.env` (`KISTE_BIND`, `KISTE_HTTP_PORT`).

### Fixes

- Copy buttons in dialogs copied nothing over plain `http` and still said "Copied". Long tokens and commands wrap, and
  one click selects all of them.
- The first line of a text file is colored completely on slow devices (#107).

There are no migrations.

## [0.3.0] - 2026-12-22

### Features

- The user menu links to the repository on GitHub and shows the running version, which opens its release notes. Pages
  without the menu (sign-in, setup, invitation, password reset, guest link) have a "Source code" link at the foot (#101).
- The sign-in page and the pages that share its frame (setup, invitation, password reset) have the look of the rest of
  the app: the brand, one line on what Kiste does and a few crates (#101).

There are no migrations. If you run a modified version for others, point `SOURCE_URL` in `apps/web/src/lib/about.ts` to
your own source.

## [0.2.0] - 2026-12-22

### Features

- The Docker image also runs natively on `linux/arm64`: Raspberry Pi 4/5 with a 64-bit system, ARM servers, Docker on
  Apple Silicon. Docker picks the right platform by itself, under the same tags as before (#97).

Otherwise this version behaves like 0.1.0; there are no migrations.

## [0.1.0] - 2026-12-21

The first public release. Kiste was developed in a private repository before; this section summarises that history
instead of listing its commits.

### Features

- **Assets and versions:** immutable versions with provenance (prompt, seed, tool, workflow), metadata read from PNG
  (ComfyUI, A1111), glTF and OBJ, thumbnails and agent-supplied renditions, version comparison, sprite sheets as
  flipbooks, agent self-checks per version. The duration of audio and video (WAV, FLAC, MP3, Ogg, MP4/MOV, WebM) is
  read from the container headers ([#52](https://github.com/quirkfish/kiste/issues/52)).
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
- **Model thumbnails:** a 3D model without a thumbnail gets one from the viewer the first time someone who may write
  opens it, and "Use this view as thumbnail" replaces it with the current view; a thumbnail an agent supplies later
  replaces the viewer's. A model upload without `thumb-256` answers with the hint `model_without_thumbnail` (REST, MCP,
  CLI), and the MCP tool `add_rendition` attaches a forgotten rendition (#79, ADR 0034).
- **Model animations:** the 3D viewer plays the animation clips of a glTF/GLB on request (clip, play/pause, loop);
  nothing plays by itself, placing a point pauses it, and thumbnails always show the static pose.
- **Deleting projects:** project admins and global admins delete an archived project for good from the archived list on
  the start page or in its settings, after a plain confirmation with what goes along (assets, versions, comments, files)
  and warnings for assets in game or needed; files other projects use stay, a token restricted to only that project is
  revoked, the slug is free again (#83, ADR 0035).
- **Storage usage:** Administration → Storage shows the data directory's total and every project's files in use and
  in the trash, sortable; the project settings show a project's numbers to its project admins (#85, ADR 0036).
- **Upload times in the library:** tiles, list and cast show the time by the calendar ("yesterday 09:15") instead of
  "yesterday" or nothing, always the one the list is sorted by; sorted by a time, the library groups hits by part of the
  day and calendar day. New sort `version`, "Newest version first", in REST, CLI and MCP, and `currentVersionCreatedAt`
  on search hits (#89).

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
- **core:** a file can be read or attached by its SHA-256 only if a version in a project you can see uses it or you
  uploaded it yourself; a token restricted to projects counts only its own uploads, and uploads no longer reveal
  whether someone else stored the file first (#34, #71, #75).
- **core:** an agent no longer makes a rejected version current, and no longer changes note, metadata or renditions of
  a version a human approved or rejected; a human's token without `verdict` is bound the same way (#37, #71, #75).
- **server:** taking a person's admin rights away revokes the open invitations they issued (#75).
- **web:** long comments show their start with "Show more"; Markdown nested too deeply, also inside tables and in `.md`
  files, is shown flat instead of stalling the browser (#71, #75).

Other fixes:

- **core:** parallel uploads of the same file no longer fail on Windows (#74).

### Changes

- `docker-compose.yml` publishes port 3000 only on `127.0.0.1`; put a reverse proxy with https in front to reach Kiste
  from other machines (#41).
- The publishable packages are named `@quirkfish/kiste` (the CLI, command `kiste`) and `@quirkfish/kiste-api` (the API
  client): the npm name `kiste` and the scope `@kiste` belong to others. The internal packages keep `@kiste/*` (#55).
- The server runs on Hono 5 (`hono` 5.0.3). The MCP SDK still brings Hono 4 for its own transports, which Kiste does
  not use (#70).

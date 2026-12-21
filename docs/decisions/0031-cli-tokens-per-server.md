# ADR 0031: The CLI keeps one token per server

- Status: accepted
- Date: 2026-12-21
- Amends: [ADR 0010](0010-cli-as-bundle.md) (section "Login and configuration")
- Decision issue: #39 (D-6 of the security review #8), option B

## Context

ADR 0010 stored a single login (`{ server, token }`) and already refused to send the stored token to another server. `KISTE_TOKEN` from the environment, however, went to whatever server the command chose, including a `--server` flag. A `--server` that someone slipped into a script, a README or a task for an agent would receive the token. The same goes for any later feature that reads a server from a file in the repository: a cloned repository must not decide where a token goes. Users with more than one Kiste server (their own and a client's) also had to log in again on every switch.

## Decision

- **Tokens are stored per server.** The config file is `{ "current": "<server>", "servers": { "<server>": { "token": "…" } } }`. The key is the normalised server URL (`normalizeServerUrl`: lowercase scheme and host, default port dropped, no trailing `/`, no credentials, query or fragment). That is origin plus path: a server under `https://example.com/kiste` is not the same as one under `https://example.com/other`, which is stricter than keying by host as `gh` and `npm` do.
- **`kiste login [url]`** checks the token and stores it under that server; logins for other servers stay. The server of the last login becomes `current`, the default when neither `--server` nor `KISTE_SERVER` names one.
- **A stored token is only sent to the server it is stored under.** For any other server the CLI says "not logged in" without sending a request.
- **`KISTE_TOKEN` is only used together with `KISTE_SERVER` from the environment.** Both come from the same place (the agent's environment or secret store), so they belong together. `KISTE_TOKEN` without `KISTE_SERVER`, or with a `--server` that names another server than `KISTE_SERVER`, is refused with the code `token_without_server` (exit 1), before any request. The CLI does not fall back to the stored login in that case: it cannot tell which of the two the user meant.
- **The server never comes from a file in the repository.** The sources are `--server`, `KISTE_SERVER` and the last login, in this order. `kiste.json` names projects and the consumer, not a server, and must not get one that the CLI would use for a token.
- **Migration.** A file in the old format `{ server, token }` is read as the login for that server (and that server as `current`); the next `kiste login` writes the new format. A token without a valid server (written by hand) is never used: the CLI asks the user to log in again and names the file.

## Rejected

- **Option A (keep):** `KISTE_TOKEN` follows `--server` to any host.
- **Option C (warn when the server differs from the last one):** a warning comes after the token has been sent, and agents do not read warnings.
- **Keying by host only:** two Kiste instances behind one host under different paths are different servers with different tokens.
- **Taking a server from `kiste.json`:** convenient for a team repository, but it would let any cloned repository choose the destination of a token.

## Consequences

- An agent that sets only `KISTE_TOKEN` and passes `--server` must set `KISTE_SERVER` instead. The token dialogs of the web UI already show both variables together.
- There is no `kiste logout`; removing a server's login means editing or deleting the config file.

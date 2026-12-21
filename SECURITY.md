# Security policy

## Reporting a vulnerability

Please do not report security problems in public issues or pull requests.

Report them privately through GitHub: on the repository page, **Security → Report a vulnerability** (private
vulnerability reporting). If that is not possible, write to rainer@quirkfish.studio.

Please include what is affected (version or commit, component: server, web UI, CLI, MCP), how to reproduce it, and what
an attacker could do with it. You will get an answer within a week. Once a fix is released, the advisory is published,
crediting you unless you prefer otherwise.

## Supported versions

Kiste has no stable release yet. Fixes go into `main` and the next release; older versions get no backports.

## Scope

Kiste is meant to be self-hosted. Its security model is described in the ADRs, notably sessions and tokens
([0004](docs/decisions/0004-sessions-for-web-tokens-for-agents.md), [0008](docs/decisions/0008-api-tokens-scopes-and-project-restriction.md)),
the content security policy ([0007](docs/decisions/0007-csp-of-the-app-shell.md)), presigned URLs
([0009](docs/decisions/0009-presigned-urls.md)), project roles ([0016](docs/decisions/0016-project-roles-and-membership.md)),
guest links ([0019](docs/decisions/0019-guest-links.md)) and access to stored files
([0033](docs/decisions/0033-blob-access-and-judged-versions.md)). Limits that are known and accepted are listed in
those records; reports about them are welcome if you see a way to exploit them beyond what they describe. Running Kiste without HTTPS outside `localhost`, or
sharing the admin token, is outside what Kiste can protect against.

# ADR 0038: Setup by an agent or by hand, connecting an agent in one step

- Status: accepted
- Date: 2026-12-30
- Amends [ADR 0003](0003-distroless-runtime-image.md) (`node` on the PATH), [ADR 0004](0004-sessions-for-web-tokens-for-agents.md) (`KISTE_PUBLIC_URL`, session cookie, CSRF check and first setup), [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md) (a token inside a text for the agent), [ADR 0009](0009-presigned-urls.md) (address of presigned URLs), [ADR 0017](0017-accounts-invitation-and-reset.md) (warnings on links) and [ADR 0019](0019-guest-links.md) (address of guest links)

## Context

The first person who set up Kiste from the README got stuck several times: the admin token had to be found in the log; "handle" meant nothing to them; the server only knew `http://localhost:3000` while it ran on a server without a name, so the browser could not even sign in; there were personal tokens and agent tokens, and the wrong one was used; and nothing said what to do after the setup.

The usual place for Kiste is a NAS or a server in a home network: opened by IP address, over plain `http`, without a domain. And whoever uses Kiste has an AI agent at hand that can do most of the setup.

## Decision

- **No address to configure.** Without `KISTE_PUBLIC_URL`, Kiste works at every address it is opened at. Links, invitations and presigned URLs carry the address of the request they answer; behind a proxy the scheme comes from `X-Forwarded-Proto`. The session cookie is `Secure` when the request came over `https`, and then has a name of its own (`__Host-kiste_session`): one host name can lead to Kiste both ways, browsers do not let a plain cookie replace a `Secure` one, and with one name a sign-in over `https` would lock out `http`. With `KISTE_PUBLIC_URL` everything stays as it was: one fixed address, the only one that accepts changes. The compose file no longer sets a default.
- **CSRF check without a configured address:** if the browser sends `Sec-Fetch-Site`, it must be `same-origin`. Browsers send it only to `https` and `localhost`; otherwise `Origin` must be `http://` plus the `Host` of the request, including the port, because cookies do not separate ports and several apps share one NAS.
- **A setup code instead of a generated admin token.** While there is no account, a code of 12 characters (60 bits) opens `POST /api/v1/setup` and nothing else. It is logged on every start (unless `KISTE_ADMIN_TOKEN` is set, which does the same) and stays the same until the setup is done; the server stores it in plain text, because whoever reads the database owns the data anyway. The link `/setup#<code>` spares typing it; like the token of an invitation it sits in the fragment and leaves the address at once. Kiste generates no admin token any more; one that is configured or was generated earlier keeps working.
- **A command in the container**, `node src/setup.ts`: it prints the setup link, and `token <name>` creates an agent with a token and prints nothing but the token, so that another command can take it in (`$(…)`) without it appearing in a conversation. It needs no sign-in: whoever can run commands in the container can read the database. Running it again gives a new token and revokes earlier ones from this command that were never used.
- **Instructions for agents** ([agent-setup.md](../agent-setup.md)): the person gives their agent one sentence, the agent asks where Kiste should run, installs it, connects itself and hands over the setup link. The person creates the account themselves.
- **"Connect agent" in the web UI** for everyone else: one dialog creates the agent and its token (all three scopes, all projects, one year) and shows one text to paste into the agent. The text says what it does, and contains address and token. If the agent has a server named `kiste` at another address, the text has it ask before removing anything: that entry may be the only place where the token of another Kiste is stored. The dialog then waits for the first request with that token. The start page offers it to admins until an agent has been in touch for the first time. An agent that did the setup has been, so the offer never appears then; one whose dialog was closed too early has not, and the offer names it.
- **The token is part of that text.** ADR 0008 keeps tokens out of prompts. Here it is accepted: the agent stores the token in its own configuration in the next step, it is that agent's own token, and it can be revoked alone. Who does not want it in the conversation copies the command from the same dialog into a terminal.

## Rejected

- **OAuth for MCP** (no token to copy): Claude Code refuses it over `http` to an address in the home network, which is the main case. A token in a header works everywhere.
- **A short code the agent exchanges for a token:** keeps the token out of the conversation, but adds an endpoint that hands out tokens without a sign-in, with its own lock and expiry, to save a copied text that is there anyway.
- **Asking for the address during setup and storing it:** one more question, wrong again as soon as the IP address changes or a second way in (Tailscale) is added.
- **A DNS server or certificates of our own:** a DNS server only for Kiste would be a second service every device has to use, and a private certificate authority one that every device has to trust. Most routers know the name of a device already, and Tailscale brings `https` for those who want it.
- **A setup without any secret** while there is no account: anyone in the network could take over a fresh instance.
- **A wizard of several pages in the web UI:** after the account there are two things to do, and the start page has room for both.

## Consequences

- **DNS rebinding:** without `KISTE_PUBLIC_URL`, a foreign website whose name is made to point to the address of Kiste counts as "opened at that name". It gets no session: the browser holds the cookie for the real address only. It could try passwords (the lock per handle applies) or a setup code (60 bits). With `KISTE_PUBLIC_URL` this is ruled out too, which is one reason to set it on a server that is not in a home network.
- **`Host` and `X-Forwarded-Proto` are trusted** for the links in a response, but only the sender of the request sees that response, so a false header harms nobody else. Kiste still derives no permission and no client address from proxy headers (ADR 0017).
- Behind a proxy that does not pass on `Host` or `X-Forwarded-Proto`, links are wrong until `KISTE_PUBLIC_URL` is set.
- Over plain `http`, passwords and tokens cross the network unencrypted. The documentation says so and names a way to `https`; the web UI warns when a link with a secret is issued.
- Without `KISTE_ADMIN_TOKEN` there is no admin token to recover with. It can be set at any time, followed by a restart.

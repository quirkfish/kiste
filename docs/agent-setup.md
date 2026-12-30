# Setting up Kiste for someone (instructions for AI agents)

You are an AI agent, and a person has asked you to set up Kiste for them: a self-hosted server where agents put the images, 3D models, sounds and texts they make, and where the person reviews them in the browser. This page takes you from nothing to a running Kiste that you are connected to. People who prefer to do it themselves find the same steps in the [README](../README.md#quick-start).

**Done** means: Kiste runs, the person is signed in with their own account, and you reach it over MCP.

## How to work

- The person may not know Docker, ports or tokens. Speak their language, use everyday words, ask one question at a time, and suggest an answer where you can. Find out yourself what you can find out.
- Say what you are about to do before you install, change or start something, and wait for a yes. Do not touch other containers, services or firewall rules.
- Keep the access token out of the conversation. The commands below pass it on without showing it.
- The person chooses their own password and types it into the browser. Never ask for it, and never create the account for them. The same goes for the password of the server: if a command needs it (`sudo`, SSH without a key), give the person the command to run.
- Never make Kiste reachable from the internet (no port forwarding in the router, no public server without `https`).

## 1. Ask where Kiste should run

Ask: **"Should Kiste run on this computer, or on another device in your network, such as a NAS or a home server?"** A device that is always on is better if several computers or a phone should reach it. If it is another device, ask how you get there, usually by SSH: address and user name.

If you cannot run commands on that device, you can still guide the person: most NAS systems have a Docker app that takes a Compose file (Container Manager on Synology, Container Station on QNAP, Portainer, Dockge). Give them the file from step 3 and the lines for `.env`, and let them run the commands in the app's terminal for the container `kiste`, there without `docker compose exec kiste` in front.

## 2. Check the computer

Run these on the computer Kiste should run on:

```bash
docker compose version          # needed: Docker with Compose, or Podman (`podman compose`)
docker ps -a --format '{{.Names}}  {{.Image}}  {{.Ports}}'
```

- No Docker: offer to install it the way its [documentation](https://docs.docker.com/engine/install/) describes for that system, on a desktop computer Docker Desktop.
- A container from `ghcr.io/quirkfish/kiste` exists already: do not install a second one. Go on with step 4.
- Something else uses port 3000: use another one, for example 3300 (`KISTE_HTTP_PORT` in step 3), and that number in every address below.

## 3. Install and start

In a new directory `kiste` on that computer:

```bash
mkdir -p kiste && cd kiste
curl -fsSLO https://raw.githubusercontent.com/quirkfish/kiste/main/docker-compose.yml
```

If Kiste runs on **another device**, or if a phone or a second computer should reach it, create a file named `.env` next to it. Without it, only the computer itself can open Kiste.

```bash
KISTE_BIND=0.0.0.0
# KISTE_HTTP_PORT=3300
```

Then start it. The second command returns when Kiste is ready:

```bash
docker compose pull
docker compose up -d --wait
```

**The address** is what the person will type into the browser and what you will use:

- on this computer only: `http://localhost:3000`
- on another device: `http://<name or IP address>:3000`. Prefer a name if the network knows one (`http://nas.local:3000`, `http://nas.fritz.box:3000`), because it stays the same when the IP address changes. With an IP address, tell the person to let the router always give the device the same one.

Check from the computer you run on that `curl -fsS <address>/api/v1/health` answers (`curl.exe` in Windows PowerShell; do not use a web fetch tool, it usually cannot reach a home network). Kiste needs no setting for its address: it works at every address it is opened at.

## 4. Connect yourself

This creates an agent in Kiste under the name you give and hands its token straight to your configuration. Use your own name, such as `Claude Code` or `Codex`: your work will appear under it. The token reaches all projects and is valid for a year.

`TOKEN_COMMAND` below stands for one of these:

```bash
cd kiste && docker compose exec -T kiste node src/setup.ts token Claude Code                  # Kiste on this computer
ssh user@nas 'cd kiste && docker compose exec -T kiste node src/setup.ts token Claude Code'   # Kiste on another device
```

**Claude Code** (in PowerShell the same):

```bash
claude mcp add --transport http --scope user kiste <address>/mcp --header "Authorization: Bearer $(TOKEN_COMMAND)"
claude mcp list
```

`claude mcp list` must show `kiste` as connected. If there is an entry named `kiste` already, ask whether it may be replaced, then run `claude mcp remove --scope user kiste` first. A failed attempt leaves an entry without a token: remove it the same way and try again.

**Codex**: `codex mcp add` cannot store a token, so add this section to `~/.codex/config.toml`, unless `[mcp_servers.kiste]` is there already:

```bash
token="$(TOKEN_COMMAND)" && printf '\n[mcp_servers.kiste]\nurl = "%s"\nhttp_headers = { "Authorization" = "Bearer %s" }\n' "<address>/mcp" "$token" >> ~/.codex/config.toml
```

**Any other agent**: add an MCP server for all projects of the person, not only the current one, with the transport "Streamable HTTP", the address `<address>/mcp` and the header `Authorization: Bearer <token>`. If you have to see the token to do that, say so.

## 5. Let the person create their account

```bash
docker compose exec kiste node src/setup.ts --url <address>
```

It prints a link that contains a setup code and works until the first account exists. Give the person the link and tell them:

- They choose a name and a password of at least 12 characters. The username is suggested from the name and cannot be changed later.
- At an address with `http://` the browser says "Not secure". In a home network that is expected; step 6 has a way around it.

Wait until they say that they see the start page. Since you are connected already, Kiste does not ask them to connect an agent.

## 6. Offer what may be useful, do not insist

- **Encryption or access from outside.** With plain `http`, passwords and tokens cross the home network unencrypted. That is a common choice at home, not one for a shared or public network. The simplest way to `https` without a domain of one's own is [Tailscale](https://tailscale.com/docs/features/tailscale-serve): install it on the computer Kiste runs on and on **every** device that should open Kiste, then run `tailscale serve --bg 3000` on the first one. It prints an address such as `https://nas.example.ts.net`, which works at home and away. MagicDNS and HTTPS certificates must be on in the Tailscale account (they are for new accounts), and the name of the device becomes public in the certificate logs. Kiste needs no setting for it; connect yourself again at the new address (step 4). `KISTE_BIND` can then go back to its default, so that Kiste is reachable through Tailscale only.
- **An existing reverse proxy or domain**: point it at port 3000 and put the address into `.env`, for example `KISTE_PUBLIC_URL=https://kiste.example.org`, then `docker compose up -d`. See [Behind a reverse proxy](features.md#behind-a-reverse-proxy).
- **Backups**: everything is in one Docker volume; [operations.md](operations.md#backup) shows how to back it up.
- **More people or agents**: in Kiste under Administration → Users and Administration → Agents.

## 7. Finish

Tell the person briefly:

1. the address of Kiste, and in which directory on which computer it is installed;
2. that they need to start a new session with you (Claude Code) or restart you (Codex), because you can use Kiste only from then on;
3. what to ask you then, for example: "Create a project for my game in Kiste and put the logo there."

How to work with Kiste afterwards is in the MCP server's own instructions and in [agents.md](agents.md).

## If something does not work

| What you see | Reason and remedy |
|---|---|
| `Cannot find module … src/setup.ts` | The image is version 0.3.0 or older: `docker compose pull`, then `docker compose up -d --wait`. |
| `Kiste does not answer` | The server is not running: `docker compose logs kiste` says why. |
| `Kiste is already set up` | An account exists. The person signs in; if nobody knows the password, see [recovery](features.md#recovery-without-an-admin-account). |
| `health` answers on the computer itself, but not from others | `KISTE_BIND=0.0.0.0` is missing in `.env` (then `docker compose up -d`), or a firewall blocks the port. |
| "Kiste does not accept changes at this address" | `KISTE_PUBLIC_URL` is set to another address. Correct it in `.env`, or remove it if there is no reverse proxy, then `docker compose up -d`. |
| The MCP server answers 401 | The token is wrong, revoked or expired. Remove the entry and repeat step 4. |

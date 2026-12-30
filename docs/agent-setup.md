# Setting up Kiste for someone (instructions for AI agents)

You are an AI agent, and a person has asked you to set up Kiste for them: a self-hosted server where agents put the images, 3D models, sounds and texts they make, and where the person reviews them in the browser. This page takes you from nothing to a running Kiste that you are connected to. People who prefer to do it themselves find the same steps in the [README](../README.md#quick-start). The other pages this one links to are next to it: `https://raw.githubusercontent.com/quirkfish/kiste/main/docs/operations.md` and so on.

**Done** means: Kiste runs, the person is signed in with their own account, and you reach it over MCP.

## How to work

- The person may not know Docker, ports or tokens. Speak their language, use everyday words, ask one question at a time, and suggest an answer where you can. Find out yourself what you can find out.
- Say what you are about to do before you install, change or start something, and wait for a yes. One yes is enough for several steps if you named them all. Do not touch other containers, services or firewall rules.
- Keep the access token out of the conversation. The commands below pass it on without showing it.
- The person chooses their own password and types it into the browser. Never ask for it, and never create the account for them. The same goes for the password of the server (`sudo`, SSH without a key).
- Never make Kiste reachable from the internet (no port forwarding in the router, no public server without `https`).

The commands work in Bash and in PowerShell unless a block names one of them. In Windows PowerShell write `curl.exe` instead of `curl`.

## 1. Ask where Kiste should run

Ask: **"Should Kiste run on this computer, or on another device in your network, such as a NAS or a home server?"** Ask too whether a phone or other computers should open it. A device that is always on is better for that, and on a Windows computer [Podman](#with-podman) cannot do it. If it is another device, ask how you get there, usually by SSH: address and user name. If you get there, put `ssh user@nas` in front of the `docker` commands in steps 2, 4 and 5.

If you do not get there, or if `docker` there needs `sudo`, the person does these steps and you guide them: [If you cannot run the commands yourself](#if-you-cannot-run-the-commands-yourself).

## 2. Check the computer

Run these for the computer Kiste should run on. If `docker` is not found, try the same with `podman`:

```bash
docker compose version
docker ps -a
```

- Needed is Docker with Compose, or Podman: see [With Podman](#with-podman). If there is none, offer to install it the way its [documentation](https://docs.docker.com/engine/install/) describes for that system, on a desktop computer Docker Desktop.
- A container from `ghcr.io/quirkfish/kiste` exists already: do not install a second one. Ask the person at which address they open it; `curl -fsS <address>/api/v1/health` shows its version. With 0.3.0 or older, offer to [upgrade](operations.md#from-03-or-older) it first, because the commands below do not exist there. Its directory is under `com.docker.compose.project.working_dir` in the output of `docker inspect <container>`. Then go on with step 4.
- You have an MCP server named `kiste` already (`claude mcp list`, or `~/.codex/config.toml`): the person probably uses a Kiste somewhere. Ask whether they want to stay with that one or have a second one. Never remove the entry without asking: its token cannot be shown again.
- `curl http://localhost:3000` must fail to connect. If something answers, the port is taken: use another one, for example 3300 (`KISTE_HTTP_PORT` in step 3), and that number in every address below.

### With Podman

Write `podman` instead of `docker` everywhere. What is different:

- `podman compose` needs `docker-compose` or `podman-compose` on the computer. It names the one it uses in a line that starts with `>>>> Executing external compose provider`; that is not an error.
- **On Windows** (with WSL, the default), Podman opens ports for that computer only, whatever `KISTE_BIND` says. If other devices should reach Kiste, use Docker Desktop, another device, or Tailscale (step 6), which passes on a port that is open for the computer itself only.
- After a restart of the computer, Kiste does not start by itself unless the systemd service `podman-restart.service` is enabled. Tell the person in step 7 that they can ask you to start it: `podman machine start` on Windows and macOS, then `podman start kiste-kiste-1`.

## 3. Install and start

Tell the person what comes now and wait for their yes: a directory with two small files, the container with Kiste, access for you to all projects in it (valid for a year, they can revoke it), and an entry in your configuration.

On the computer Kiste should run on, in a directory `kiste` in the home directory (if that exists already with something else in it, choose another name):

```bash
mkdir ~/kiste
cd ~/kiste
curl -fsSLO https://raw.githubusercontent.com/quirkfish/kiste/main/docker-compose.yml
```

If Kiste runs on **another device**, or if a phone or a second computer should reach it (not possible with Podman on Windows), create a plain text file named `.env` in the same directory. Without it, only the computer itself can open Kiste.

```bash
KISTE_BIND=0.0.0.0
# KISTE_HTTP_PORT=3300
```

Then start it, in that directory (`cd ~/kiste` first if your commands do not remember it). The second command returns when Kiste is ready:

```bash
docker compose pull
docker compose up -d --wait
```

**The address** is what the person will type into the browser and what you will use:

- on this computer only: `http://localhost:3000`
- on another device: `http://<name or IP address>:3000`. Prefer a name if the network knows one (`http://nas.local:3000`, `http://nas.fritz.box:3000`), because it stays the same when the IP address changes. With an IP address, tell the person to let the router always give the device the same one.

Check from the computer you run on that `curl -fsS <address>/api/v1/health` answers (do not use a web fetch tool, it usually cannot reach a home network). Kiste needs no setting for its address: it works at every address it is opened at.

## 4. Connect yourself

This creates an agent in Kiste under the name you give and hands its token straight to your configuration. Use your own name, such as `Claude Code` or `Codex`: your work will appear under it. The token reaches all projects and is valid for a year.

`TOKEN_COMMAND` below stands for the first of these commands if Kiste runs on this computer, for the second one if it runs on another device. `kiste-kiste-1` is the name of the container; `docker ps` shows it if it is another one. Do not run the command by itself: it prints the token.

```bash
docker exec kiste-kiste-1 node src/setup.ts token Claude Code
ssh user@nas docker exec kiste-kiste-1 node src/setup.ts token Claude Code
```

**If you have an MCP server named `kiste` already**, look at its address. If it leads to this Kiste, replace it. If it leads to another one, ask whether the person still uses that. If they do, leave it alone, write another name such as `kiste-2` instead of `kiste` in the commands below, and tell them which name is which Kiste.

### Claude Code

To replace an entry, remove it first with `claude mcp remove --scope user kiste`.

```bash
# Bash
token="$(TOKEN_COMMAND)" && claude mcp add --transport http --scope user kiste <address>/mcp --header "Authorization: Bearer $token"
```

```powershell
# PowerShell
$token = TOKEN_COMMAND
if ($token) { claude mcp add --transport http --scope user kiste <address>/mcp --header "Authorization: Bearer $token" }
```

Then `claude mcp list` must show the new entry as connected. If the command `claude` does not exist, as with the Claude desktop app, use the program you are running in: `"$CLAUDE_CODE_EXECPATH" mcp …` in Bash, `& $env:CLAUDE_CODE_EXECPATH mcp …` in PowerShell.

### Codex

`codex mcp add` cannot store a token, so add a section to `~/.codex/config.toml`. To replace the section `[mcp_servers.kiste]`, delete it first.

```bash
# Bash
token="$(TOKEN_COMMAND)" && mkdir -p ~/.codex && printf '\n[mcp_servers.kiste]\nurl = "%s"\nhttp_headers = { "Authorization" = "Bearer %s" }\n' "<address>/mcp" "$token" >> ~/.codex/config.toml && curl -fsS -H "Authorization: Bearer $token" <address>/api/v1/auth/me
```

```powershell
# PowerShell (not with >>, which may write another encoding and break the file)
$token = TOKEN_COMMAND
if ($token) { [IO.File]::AppendAllText("$HOME/.codex/config.toml", "`n[mcp_servers.kiste]`nurl = `"<address>/mcp`"`nhttp_headers = { `"Authorization`" = `"Bearer $token`" }`n"); curl.exe -fsS -H "Authorization: Bearer $token" <address>/api/v1/auth/me }
```

The last part checks the token: it must print the agent you just created.

### Any other agent

Add an MCP server for all projects of the person, not only the current one, with the transport "Streamable HTTP", the address `<address>/mcp` and the header `Authorization: Bearer <token>`. Check the token with a request to `<address>/api/v1/auth/me` as above. If you have to see the token to do that, say so.

## 5. Let the person create their account

```bash
docker exec kiste-kiste-1 node src/setup.ts --url <address>
```

It prints a link that contains a setup code and works until the first account exists. Give the person the link and tell them:

- They choose a name and a password of at least 12 characters. The username is suggested from the name and cannot be changed later.
- At an address with `http://` other than `localhost` the browser says "Not secure". In a home network that is expected; step 6 has a way around it.

Wait until they say that they see the start page. Since you have been in touch already, Kiste does not ask them to connect an agent.

## 6. Offer what may be useful, do not insist

If Kiste is for this computer only, the last two are enough.

- **Encryption or access from outside.** With plain `http`, passwords and tokens cross the home network unencrypted. That is a common choice at home, not one for a shared or public network. The simplest way to `https` without a domain of one's own is [Tailscale](https://tailscale.com/docs/features/tailscale-serve): install it on the computer Kiste runs on and on **every** device that should open Kiste, then run `tailscale serve --bg 3000` on the first one. It prints an address such as `https://nas.example.ts.net`, which works at home and away. MagicDNS and HTTPS certificates must be on in the Tailscale account (they are for new accounts), and the name of the device becomes public in the certificate logs. Kiste needs no setting for it; connect yourself again at the new address (step 4). `KISTE_BIND` can then go back to its default, so that Kiste is reachable through Tailscale only.
- **An existing reverse proxy or domain**: point it at port 3000 and put the address into `.env`, for example `KISTE_PUBLIC_URL=https://kiste.example.org`, then `docker compose up -d`. See [Behind a reverse proxy](features.md#behind-a-reverse-proxy).
- **Backups**: everything is in one Docker volume; [operations.md](operations.md#in-every-shell-also-on-windows) shows how to back it up.
- **More people or agents**: in Kiste under Administration → Users and Administration → Agents.

## 7. Finish

Tell the person briefly:

1. the address of Kiste, in which directory on which computer it is installed, and whether it starts by itself after a restart of that computer (with Docker yes, with Docker Desktop once that runs, with [Podman](#with-podman) not always);
2. that they need to start a new session with you (Claude Code) or restart you (Codex), because you can use Kiste only from then on;
3. what to ask you then, for example: "Create a project for my game in Kiste and put the logo there." If you are connected to two, say the name of the new one instead of "Kiste".

How to work with Kiste afterwards is in the MCP server's own instructions and in [agents.md](agents.md).

## If you cannot run the commands yourself

This is the way if you have no access to the device, or if `docker` there needs `sudo`: a password prompt does not work inside the commands of step 4. The person does steps 2 and 3, creates the account, and connects you from the browser.

1. **Install.** With a terminal on the device, give the person the commands of steps 2 and 3, with `sudo` in front of `docker`. Without one, most NAS systems have a Docker app that takes a Compose file (Container Manager on Synology, Container Station on QNAP, Portainer, Dockge). Give them the content of `docker-compose.yml` with two changes: without the line `build: .`, and with `"3000:3000"` as the port, so that other devices reach it.
2. **Account.** The log of the container, which such an app shows with one click, contains `"setupCode":"…"` until the first account exists. The person opens `<address>/setup`, enters the code and creates the account. (The app's terminal for the container does not help: there is no shell in it.)
3. **Connect.** The start page then offers **Connect agent**. The person chooses you, copies the text Kiste shows and pastes it into this conversation; you do what it says. Tell them before that the text contains your access token. It is only for you, and they can revoke it at any time under Administration → Agents.

Then go on with step 6.

## If something does not work

| What you see | Reason and remedy |
|---|---|
| `exec: "node": executable file not found` or `Cannot find module … src/setup.ts` | The image is version 0.3.0 or older: [upgrade](operations.md#from-03-or-older). |
| `docker: command not found` over SSH, although it is installed | Commands sent through SSH get a shorter `PATH`. Use the full path, on Synology `/usr/local/bin/docker`; elsewhere `ssh user@nas 'bash -lc "which docker"'` often shows it, or the person finds it with `which docker` after signing in. |
| `sudo: a terminal is required` or `permission denied` for the Docker socket | Go on with [If you cannot run the commands yourself](#if-you-cannot-run-the-commands-yourself). |
| `Kiste does not answer` | The server is not running: `docker logs kiste-kiste-1` says why. |
| `Kiste is already set up` | An account exists. The person signs in; if nobody knows the password, see [recovery](features.md#recovery-without-an-admin-account). |
| `health` answers on the computer itself, but not from others | `KISTE_BIND=0.0.0.0` is missing in `.env` (then `docker compose up -d`), Kiste runs in [Podman on Windows](#with-podman), a compose file from version 0.3 or older ignores it ([upgrade](operations.md#from-03-or-older)), or a firewall blocks the port. |
| "Kiste does not accept changes at this address" | `KISTE_PUBLIC_URL` is set to another address, in `.env` or by a compose file from version 0.3 or older. Correct it, or remove it if there is no reverse proxy, then `docker compose up -d`. |
| The MCP server answers 401 | The entry has no token, or one that is wrong, revoked or expired. Remove the entry and repeat step 4: the agent stays the same and gets a new token. |

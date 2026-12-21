import { saveConfig, withLogin } from "../config.ts";
import { call, createApiClient, normalizeServerUrl, resolveServer } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { describeMe } from "../identity.ts";
import { readSecret } from "../prompt.ts";
import type { Command } from "./command.ts";

export const login: Command = {
  name: "login",
  summary: "Sign in with an API token and save the login",
  usage: "login [url]",
  details: [
    "Asks for the token without echo, checks it with the server and saves it for that server in",
    "the config file (mode 0600). Every server has its own token, which is only ever sent to it;",
    "the server of the last login is the default for later commands. Without a url the server",
    "comes from --server, KISTE_SERVER or the last login. For scripts the token can be piped to stdin:",
    '  printf %s "$TOKEN" | kiste login http://localhost:3000',
  ].join("\n"),
  async run(ctx, { positionals }) {
    if (positionals.length > 1)
      throw usageError("login takes at most one argument: the server url.");
    const [url] = positionals;
    let server: string | undefined;
    if (url !== undefined) {
      server = normalizeServerUrl(url);
      if (!server)
        throw usageError(
          `"${url}" is not a valid server URL (expected http:// or https://, e.g. http://localhost:3000)`,
        );
    } else {
      server = await resolveServer(ctx);
    }
    if (!server)
      throw usageError(
        'No server given. Usage: kiste login <url> (e.g. "kiste login http://localhost:3000").',
      );

    // Check before anything is saved: a wrong token does not overwrite a working login.
    const token = await readSecret(ctx.rt.stdin, ctx.rt.stderr, `Token for ${server}: `);
    ctx.out.addSecret(token);
    const me = await call(
      server,
      createApiClient(ctx, { server, token }).api.GET("/auth/me"),
    ).catch((err) => {
      // The other commands' message suggests `kiste login`; here a token was just entered.
      if (err instanceof CliError && err.code === "unauthorized") {
        throw err.with(
          err.code,
          "The server rejected the token (HTTP 401). Check it and try again.",
        );
      }
      throw err;
    });
    // Other servers' logins stay. A broken file is replaced: its error message sends the user here.
    const saved = await ctx.loadConfig().catch(() => undefined);
    await saveConfig(ctx.configPath, withLogin(saved, server, token));

    if (ctx.rt.env.KISTE_SERVER || ctx.rt.env.KISTE_TOKEN) {
      ctx.out.note("Note: KISTE_SERVER and KISTE_TOKEN take precedence over the saved login.");
    }
    const { who, auth } = describeMe(me);
    ctx.out.result(
      { server, configPath: ctx.configPath, ...me },
      `Logged in to ${server}\nUser: ${who}\nAuth: ${auth}\nSaved to ${ctx.configPath}`,
    );
  },
};

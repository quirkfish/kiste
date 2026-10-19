import { call, createApiClient, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { describeMe } from "../identity.ts";
import type { Command } from "./command.ts";

export const whoami: Command = {
  name: "whoami",
  summary: "Show who the token belongs to and what it may do",
  usage: "whoami",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw usageError("whoami takes no arguments.");
    const connection = await resolveConnection(ctx);
    const me = await call(connection.server, createApiClient(ctx, connection).api.GET("/auth/me"));
    const { who, auth, scopes, projects } = describeMe(me);
    ctx.out.result(
      { server: connection.server, ...me },
      [
        `Server:   ${connection.server}`,
        `User:     ${who}`,
        `Auth:     ${auth}`,
        `Scopes:   ${scopes}`,
        `Projects: ${projects}`,
      ].join("\n"),
    );
  },
};

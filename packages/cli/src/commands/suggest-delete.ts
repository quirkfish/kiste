import { parseRef, resolveAsset } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { stringOption } from "../options.ts";
import type { Command } from "./command.ts";

export const suggestDelete: Command = {
  name: "suggest-delete",
  summary: "Suggest that a human delete an asset (agents never delete)",
  usage: "suggest-delete <project/asset> --reason <text>",
  details: [
    "Options:",
    optionsHelp([
      ["--reason <text>", "Why it can go, e.g. a duplicate or a superseded experiment"],
      ["--withdraw", "Take the suggestion back"],
    ]),
    "",
    "The suggestion shows in the library; a human moves the asset to the trash or dismisses it. A new suggestion",
    "replaces the previous one. An asset in the game (kiste sync) cannot be suggested (in_game).",
    "With --json the output is the asset as the API returns it.",
  ].join("\n"),
  options: { reason: { type: "string" }, withdraw: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) {
      throw usageError("suggest-delete takes exactly one argument: the asset (project/asset).");
    }
    const ref = parseRef(positionals[0]);
    const withdraw = values.withdraw === true;
    const reason = stringOption(values, "reason")?.trim();
    if (!withdraw && !reason) throw usageError("--reason is required (or --withdraw).");

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const asset = await resolveAsset(server, client, ref);
    const params = { params: { path: { id: asset.id } } };
    const updated = await call(
      server,
      withdraw
        ? client.api.DELETE("/assets/{id}/deletion-suggestion", params)
        : client.api.PUT("/assets/{id}/deletion-suggestion", {
            ...params,
            body: { reason: reason ?? "" },
          }),
    );
    ctx.out.result(
      updated,
      withdraw
        ? `Withdrew the deletion suggestion for ${plain(asset.ref)}.`
        : `Suggested deleting ${plain(asset.ref)} (${plain(reason ?? "")}). A human decides.`,
    );
  },
};

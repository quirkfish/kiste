import { parseRef, resolveAsset } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import type { Command } from "./command.ts";

export const needed: Command = {
  name: "needed",
  summary: "Mark an asset as needed outside the game (website, itch, social)",
  usage: "needed <project/asset> <purpose> | needed <project/asset> --clear",
  details: [
    "Options:",
    optionsHelp([["--clear", "Remove the mark: the asset is no longer needed"]]),
    "",
    "For material that is never in the game but still used: website screenshots, store pages, trailers, social",
    "media clips. Purpose is short and free, e.g. website, itch, social; reuse the purposes the project has.",
    "A marked asset shows as Needed on the project page and cannot be trashed or suggested for deletion.",
    "With --json the output is the asset as the API returns it.",
  ].join("\n"),
  options: { clear: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    const clear = values.clear === true;
    if (positionals.length !== (clear ? 1 : 2)) {
      throw usageError(
        clear
          ? "needed --clear takes exactly one argument: the asset (project/asset)."
          : "needed takes two arguments: the asset (project/asset) and the purpose (or --clear).",
      );
    }
    const ref = parseRef(positionals[0]);
    const purpose = positionals[1]?.trim() ?? "";
    if (!clear && !purpose) throw usageError("The purpose is empty.");

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const asset = await resolveAsset(server, client, ref);
    const params = { params: { path: { id: asset.id } } };
    const updated = await call(
      server,
      clear
        ? client.api.DELETE("/assets/{id}/needed", params)
        : client.api.PUT("/assets/{id}/needed", { ...params, body: { purpose } }),
    );
    ctx.out.result(
      updated,
      clear
        ? `${plain(asset.ref)} is no longer marked as needed.`
        : `Marked ${plain(asset.ref)} as needed for ${plain(purpose)}.`,
    );
  },
};

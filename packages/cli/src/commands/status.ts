import { VERSION_STATUSES } from "@kiste/core";
import { explainNotFound, parseRef, resolveAsset, versionNumber } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { integerOption, stringOption } from "../options.ts";
import type { Command } from "./command.ts";

export const status: Command = {
  name: "status",
  summary: "Set the status of a version: draft, review, approved or rejected",
  usage: "status <project/asset> <status>",
  details: [
    "Options:",
    optionsHelp([
      ["--version <n>", "Version to change (default: the current one)"],
      ["--reason <text>", "Why; shown in the status history"],
    ]),
    "",
    "Agents may only set draft and review; approving and rejecting is up to a human. Once a human approved or",
    "rejected a version, an agent no longer changes its status: upload a new version instead.",
    'review means you consider the version done: it waits for no one and rings no bell; a human sees it as "new"',
    "when they review the project;",
    "draft is only for steps in between. A finished result goes to review, also each motif of a series. To ask a",
    "human something, @mention them in a comment (kiste comment), or leave a candidate set without a favorite.",
    "With --json the output is the version as the API returns it.",
  ].join("\n"),
  options: {
    version: { type: "string" },
    reason: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 2) {
      throw usageError(
        `status takes two arguments: the asset (project/asset) and the new status (${VERSION_STATUSES.join(", ")}).`,
      );
    }
    const ref = parseRef(positionals[0]);
    const wanted = VERSION_STATUSES.find((s) => s === positionals[1]);
    if (!wanted) {
      throw usageError(
        `The status must be one of ${VERSION_STATUSES.join(", ")}, not "${positionals[1]}".`,
      );
    }
    const requested = integerOption(values, "version", { min: 1 });
    const reason = stringOption(values, "reason");

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const asset = await resolveAsset(server, client, ref);
    const number = versionNumber(asset, requested);
    const version = await call(
      server,
      client.api.POST("/assets/{id}/versions/{n}/status", {
        params: { path: { id: asset.id, n: number } },
        body: { status: wanted, reason },
      }),
    ).catch((err) => {
      throw explainNotFound(err, `Version ${number} of ${asset.ref} not found.`);
    });
    ctx.out.result(
      version,
      `Status of ${plain(asset.ref)} version ${number} is now ${plain(version.status)}${reason?.trim() ? ` (${reason.trim()})` : ""}.`,
    );
  },
};

import { ASSET_TYPES, VERSION_STATUSES } from "@kiste/core";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { renderTable } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { choiceOption, integerOption, stringOption } from "../options.ts";
import type { Command } from "./command.ts";

export const search: Command = {
  name: "search",
  summary: "Find assets by words, project, type, status or tag",
  usage: "search [term…]",
  details: [
    "Full text over names, descriptions, tags, prompts and comments; every word must occur (also as a",
    "word start). Without a term it lists by the filters alone, newest first.",
    "",
    "Options:",
    optionsHelp([
      ["--project <slug>", "Only this project"],
      ["--type <type>", `One of ${ASSET_TYPES.join(", ")}`],
      ["--status <status>", `Status of the current version: ${VERSION_STATUSES.join(", ")}`],
      ["--tag <tag>", "Only assets with this tag; `stil` also finds `stil/lowpoly`"],
      ["--limit <n>", "At most this many hits, 1 to 200 (default 50)"],
    ]),
    "",
    "Candidate sets are not listed. With --json the output is {items, nextCursor} as the API returns it.",
  ].join("\n"),
  options: {
    project: { type: "string" },
    type: { type: "string" },
    status: { type: "string" },
    tag: { type: "string" },
    limit: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const type = choiceOption(values, "type", ASSET_TYPES);
    const status = choiceOption(values, "status", VERSION_STATUSES);
    const limit = integerOption(values, "limit", { min: 1, max: 200 });

    const connection = await resolveConnection(ctx);
    const { api } = createApiClient(ctx, connection);
    const result = await call(
      connection.server,
      api.GET("/search", {
        params: {
          query: {
            // Mehrere Wörter ohne Anführungszeichen sind eine Suche, nicht mehrere Argumente.
            q: positionals.length > 0 ? positionals.join(" ") : undefined,
            project: stringOption(values, "project"),
            type,
            status,
            tag: stringOption(values, "tag"),
            limit,
          },
        },
      }),
    );

    const rows = result.items.map((hit) => [
      hit.ref,
      hit.type,
      hit.status ?? "-",
      hit.currentVersion === null ? "-" : `v${hit.currentVersion}`,
      String(hit.openComments),
      hit.tags.join(","),
      hit.name,
    ]);
    const table =
      rows.length === 0
        ? "No assets found."
        : renderTable(["REF", "TYPE", "STATUS", "VERSION", "COMMENTS", "TAGS", "NAME"], rows);
    ctx.out.result(
      result,
      result.nextCursor
        ? `${table}\n\nMore assets match: narrow the search, or raise --limit (up to 200).`
        : table,
    );
  },
};

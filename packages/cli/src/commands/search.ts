import {
  ASSET_TYPES,
  SEARCH_KINDS,
  SEARCH_SORTS,
  USAGE_STATES,
  VERSION_STATUSES,
} from "@kiste/core";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { DESCRIPTION_EXCERPT, excerpt, renderTable } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { choiceOption, integerOption, stringOption } from "../options.ts";
import type { Command } from "./command.ts";

export const search: Command = {
  name: "search",
  summary: "Find assets by words, project, type, status or tag",
  usage: "search [term…]",
  details: [
    "Full text over names, descriptions, tags, prompts and comments; by default every word must occur (also as a",
    "word start). Without a term it lists by the filters alone, newest first.",
    "",
    "To find what fits a need, give a few keywords (not a sentence: filler words count as words, too) and --any:",
    "one word is enough, and assets with more of the words come first; add --sort approved to see approved ones",
    'first. For example: kiste search "calm space" --type audio --any --sort approved',
    "",
    "Options:",
    optionsHelp([
      ["--any", "One of the words is enough (default: all of them must occur)"],
      [
        "--sort <sort>",
        `One of ${SEARCH_SORTS.join(", ")} (default: relevance with a term, else created)\napproved: approved first, then review, draft, rejected; within each group by relevance\nversion: newest upload of the current version first (sets: of the newest candidate)`,
      ],
      [
        "--kind <kind>",
        `One of ${SEARCH_KINDS.join(", ")} (default: asset); any lists assets and candidate sets\ntogether, a set shows as "set" in the column TYPE`,
      ],
      ["--project <slug>", "Only this project"],
      ["--type <type>", `One of ${ASSET_TYPES.join(", ")}`],
      ["--status <status>", `Status of the current version: ${VERSION_STATUSES.join(", ")}`],
      ["--tag <tag>", "Only assets with this tag; `stil` also finds `style/lowpoly`"],
      [
        "--in-game <state>",
        `One of ${USAGE_STATES.join(", ")}: used by the game (as of the last kiste sync), used before
but no longer, or never`,
      ],
      ["--limit <n>", "At most this many hits, 1 to 200 (default 50)"],
    ]),
    "",
    "Each hit shows its tags and, in a line below, its description (cut short; kiste show has all of it).",
    "With --json the output is {items, nextCursor} as the API returns it, with the whole description and the tags.",
  ].join("\n"),
  options: {
    any: { type: "boolean" },
    sort: { type: "string" },
    kind: { type: "string" },
    project: { type: "string" },
    type: { type: "string" },
    status: { type: "string" },
    tag: { type: "string" },
    "in-game": { type: "string" },
    limit: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const type = choiceOption(values, "type", ASSET_TYPES);
    const status = choiceOption(values, "status", VERSION_STATUSES);
    const sort = choiceOption(values, "sort", SEARCH_SORTS);
    const kind = choiceOption(values, "kind", SEARCH_KINDS);
    const limit = integerOption(values, "limit", { min: 1, max: 200 });
    const inGame = choiceOption(values, "in-game", USAGE_STATES);

    const connection = await resolveConnection(ctx);
    const { api } = createApiClient(ctx, connection);
    const result = await call(
      connection.server,
      api.GET("/search", {
        params: {
          query: {
            // Several words without quotes are one search, not several arguments.
            q: positionals.length > 0 ? positionals.join(" ") : undefined,
            match: values.any === true ? "any" : undefined,
            project: stringOption(values, "project"),
            type,
            status,
            kind,
            sort,
            tag: stringOption(values, "tag"),
            inGame,
            limit,
          },
        },
      }),
    );

    const rows = result.items.map((hit) => [
      hit.ref,
      // A set has no meaningful type; `set` is not an asset type and therefore unambiguous.
      hit.kind === "candidate_set" ? "set" : hit.type,
      hit.status ?? "-",
      hit.currentVersion === null ? "-" : `v${hit.currentVersion}`,
      String(hit.openComments),
      hit.tags.join(","),
      hit.name,
    ]);
    // The description on a line below: as a column it would make every row very wide.
    const notes = result.items.map((hit) => excerpt(hit.description, DESCRIPTION_EXCERPT));
    const table =
      rows.length === 0
        ? "No assets found."
        : renderTable(
            ["REF", "TYPE", "STATUS", "VERSION", "COMMENTS", "TAGS", "NAME"],
            rows,
            notes,
          );
    ctx.out.result(
      result,
      result.nextCursor
        ? `${table}\n\nMore assets match: narrow the search, or raise --limit (up to 200).`
        : table,
    );
  },
};

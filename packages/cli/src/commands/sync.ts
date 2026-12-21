import { resolve } from "node:path";
import { createApiClient, resolveConnection } from "../connection.ts";
import { CliError, ReportedError, usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import {
  consumerOf,
  findManifest,
  MANIFEST_NAME,
  readManifest,
  UNNAMED_NOTE,
  writeManifest,
} from "../manifest.ts";
import {
  checkManifest,
  confirmationNeeded,
  describeSkip,
  projectList,
  reportUsage,
  SKIP_REMEDY,
  type UsageSkip,
} from "../usage.ts";
import type { Command } from "./command.ts";

export const sync: Command = {
  name: "sync",
  summary: `Tell Kiste which versions the game uses, from ${MANIFEST_NAME}`,
  usage: "sync",
  details: [
    "Options:",
    optionsHelp([
      ["--dry-run", `Only show what would change; neither Kiste nor ${MANIFEST_NAME} change`],
      ["--yes", "Report even an empty list to a project (see below)"],
    ]),
    "",
    `Reads the nearest ${MANIFEST_NAME} (this directory or above) and checks every file in it (ADR 0023): a missing`,
    `file is dropped from ${MANIFEST_NAME} and no longer counts as in the game; a file whose SHA-256 differs from`,
    "its version stays in the game and is reported as modified. Then it sends the complete list to each Kiste",
    "project (PUT /projects/{project}/usage, editor role) under the repo's consumer name from kiste.json (kiste init;",
    'a file without a name reports as "default", the list all files without a name share, and gets a note on',
    "stderr): Kiste replaces that consumer's list in the project and leaves the lists of other repos alone (ADR 0026).",
    "In every repo that uses assets from Kiste, run kiste init once, then kiste sync after every change to the assets",
    "in the repo (also after taking assets out); a git hook can do that for you. A repo reports for every project it",
    "has files from. A project the token cannot reach (HTTP 404 or 403) is skipped with a message on stderr naming",
    "the status and the server's code, the others are reported, and the command exits with 1 at the end.",
    "An empty list takes every asset of the project out of the game for this consumer. If a project would get one",
    `(no file from it in ${MANIFEST_NAME} is left), sync reports nothing and fails with code confirm unless --yes is`,
    `given: ${MANIFEST_NAME} comes with the repo, and one from a stranger's repo must not empty a list with your token.`,
    "With --dry-run --json the output is {file, consumer, missing, modified, projects: {<project>: <files>}, empty:",
    "[<project>]}. With --json the output is {file, consumer, missing, modified, skipped: [<project>], projects: {<project>:",
    "{consumer, added, removed, changed, unchanged, syncedAt}}}.",
  ].join("\n"),
  options: { "dry-run": { type: "boolean" }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw usageError("sync takes no arguments.");
    const dryRun = values["dry-run"] === true;
    const file = await findManifest(resolve("."));
    if (!file) {
      throw new CliError(
        "manifest",
        `No ${MANIFEST_NAME} here or above. Run kiste init in the root of the game's repo first.`,
      );
    }
    const manifest = await readManifest(file);
    const consumer = consumerOf(manifest);
    // Once per run, on stderr in every mode; stdout stays as it was.
    if (manifest.consumer === undefined) ctx.out.alert(UNNAMED_NOTE);
    const { kept, missing, modified, byProject } = await checkManifest(file, manifest);
    const emptied = [...byProject].filter(([, list]) => list.length === 0).map(([p]) => p);

    const lines = [
      ...missing.map((p) => `Missing, no longer in the game: ${plain(p)}`),
      ...modified.map((p) => `Modified in the repo: ${plain(p)}`),
    ];
    if (dryRun) {
      ctx.out.result(
        {
          file,
          consumer,
          missing,
          modified,
          projects: Object.fromEntries([...byProject].map(([p, l]) => [p, l.length])),
          empty: emptied,
        },
        [
          ...lines,
          `Dry run: would report ${kept.length} file${kept.length === 1 ? "" : "s"} to ${byProject.size} project${byProject.size === 1 ? "" : "s"} as the consumer ${plain(consumer)}.`,
          ...(emptied.length > 0 ? [`An empty list to ${projectList(emptied)} needs --yes.`] : []),
        ].join("\n"),
      );
      return;
    }
    if (emptied.length > 0 && values.yes !== true) {
      throw confirmationNeeded(
        `sync would report an empty list as ${plain(consumer)} to ${projectList(emptied)} (no file from ${emptied.length === 1 ? "it" : "them"} is left in ${file}), which takes every asset there out of the game for ${plain(consumer)}.`,
        { consumer, empty: emptied },
      );
    }

    const connection = await resolveConnection(ctx);
    const client = createApiClient(ctx, connection);
    const results: Record<string, unknown> = {};
    const skipped: (UsageSkip & { project: string })[] = [];
    for (const [project, entries] of byProject) {
      const report = await reportUsage(connection, client, project, consumer, entries);
      if (!report.ok) {
        skipped.push({ project, status: report.status, code: report.code });
        continue;
      }
      const { result } = report;
      results[project] = result;
      lines.push(
        `${plain(project)}: ${entries.length} in the game (${result.added} new, ${result.removed} removed, ${result.changed} changed).`,
      );
    }
    // A skipped project also stays in the file, so that the next run tries it again.
    manifest.assets = kept.map(({ state: _, ...e }) => e);
    manifest.projects = [...byProject.keys()];
    await writeManifest(file, manifest);
    ctx.out.result(
      {
        file,
        consumer,
        missing,
        modified,
        skipped: skipped.map((s) => s.project),
        projects: results,
      },
      lines.join("\n") || "Nothing to report.",
    );
    // On stderr in every mode, including --quiet and --json.
    for (const skip of skipped) {
      ctx.out.alert(
        `Skipped ${plain(skip.project)}: the token cannot reach it (${describeSkip(skip)}), so nothing was reported there. ${SKIP_REMEDY}`,
      );
    }
    if (skipped.length > 0) {
      throw new ReportedError(
        "skipped",
        `Skipped ${skipped.length} project${skipped.length === 1 ? "" : "s"}: ${skipped.map((s) => s.project).join(", ")}.`,
      );
    }
  },
};

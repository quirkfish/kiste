import { resolve } from "node:path";
import { createApiClient, resolveConnection } from "../connection.ts";
import { CliError, ReportedError, usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import {
  consumerOf,
  findManifest,
  MANIFEST_NAME,
  type ManifestEntry,
  readManifest,
  sha256Of,
  writeManifest,
} from "../manifest.ts";
import { reportUsage } from "../usage.ts";
import type { Command } from "./command.ts";

/** Was `sync` an einer Datei aus `kiste.json` findet. */
type Checked = ManifestEntry & { state: "ok" | "modified" | "missing" };

export const sync: Command = {
  name: "sync",
  summary: `Tell Kiste which versions the game uses, from ${MANIFEST_NAME}`,
  usage: "sync",
  details: [
    "Options:",
    optionsHelp([
      ["--dry-run", `Only show what would change; neither Kiste nor ${MANIFEST_NAME} change`],
    ]),
    "",
    `Reads the nearest ${MANIFEST_NAME} (this directory or above) and checks every file in it (ADR 0023): a missing`,
    `file is dropped from ${MANIFEST_NAME} and no longer counts as in the game; a file whose SHA-256 differs from`,
    "its version stays in the game and is reported as modified. Then it sends the complete list to each Kiste",
    "project (PUT /projects/{project}/usage, editor role) under the repo's consumer name from kiste.json (kiste init;",
    'a file without a name reports as "default"): Kiste replaces that consumer\'s list in the project and leaves the',
    "lists of other repos alone (ADR 0026). In every repo that uses assets from Kiste, run kiste init once, then",
    "kiste sync after every change to the assets in the repo (also after taking assets out); a git hook can do that",
    "for you. A repo reports for every project it has files from. A project the token cannot reach (HTTP 404 or 403)",
    "is skipped with a message, the others are reported, and the command exits with 1 at the end.",
    "With --json the output is {file, consumer, missing, modified, skipped: [<project>], projects: {<project>:",
    "{added, removed, changed, unchanged, syncedAt}}}.",
  ].join("\n"),
  options: { "dry-run": { type: "boolean" } },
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
    const base = resolve(file, "..");
    const checked: Checked[] = await Promise.all(
      manifest.assets.map(async (e): Promise<Checked> => {
        const sha = await sha256Of(resolve(base, e.path)).catch(() => undefined);
        return {
          ...e,
          state: sha === undefined ? "missing" : sha === e.sha256 ? "ok" : "modified",
        };
      }),
    );
    const kept = checked.filter((e) => e.state !== "missing");
    const missing = checked.filter((e) => e.state === "missing").map((e) => e.path);
    const modified = kept.filter((e) => e.state === "modified").map((e) => e.path);

    // Je Projekt die vollständige Liste; Projekte, an die schon gemeldet wurde, auch leer.
    const byProject = new Map<
      string,
      { asset: string; version: number; path: string; modified: boolean }[]
    >(manifest.projects.map((p) => [p, []]));
    for (const e of kept) {
      const [project, asset] = e.ref.split("/") as [string, string];
      const list = byProject.get(project) ?? [];
      list.push({ asset, version: e.version, path: e.path, modified: e.state === "modified" });
      byProject.set(project, list);
    }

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
        },
        [
          ...lines,
          `Dry run: would report ${kept.length} file${kept.length === 1 ? "" : "s"} to ${byProject.size} project${byProject.size === 1 ? "" : "s"} as the consumer ${plain(consumer)}.`,
        ].join("\n"),
      );
      return;
    }

    const connection = await resolveConnection(ctx);
    const client = createApiClient(ctx, connection);
    const results: Record<string, unknown> = {};
    const skipped: string[] = [];
    for (const [project, entries] of byProject) {
      const result = await reportUsage(connection, client, project, consumer, entries);
      if (!result) {
        skipped.push(project);
        continue;
      }
      results[project] = result;
      lines.push(
        `${plain(project)}: ${entries.length} in the game (${result.added} new, ${result.removed} removed, ${result.changed} changed).`,
      );
    }
    // Auch ein übersprungenes Projekt bleibt in der Datei, damit der nächste Lauf es wieder versucht.
    manifest.assets = kept.map(({ state: _, ...e }) => e);
    manifest.projects = [...byProject.keys()];
    await writeManifest(file, manifest);
    ctx.out.result(
      { file, consumer, missing, modified, skipped, projects: results },
      lines.join("\n") || "Nothing to report.",
    );
    // Auf stderr in jeder Betriebsart, auch mit --quiet und --json.
    for (const project of skipped) {
      ctx.out.alert(
        `Skipped ${plain(project)}: the token cannot reach it (HTTP 404 or 403), so nothing was reported there.`,
      );
    }
    if (skipped.length > 0) {
      throw new ReportedError(
        "skipped",
        `Skipped ${skipped.length} project${skipped.length === 1 ? "" : "s"}: ${skipped.join(", ")}.`,
      );
    }
  },
};

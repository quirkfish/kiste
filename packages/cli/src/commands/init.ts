import { join, resolve } from "node:path";
import { USAGE_DEFAULT_CONSUMER, validConsumer } from "@kiste/core";
import { createApiClient, resolveConnection } from "../connection.ts";
import { CliError, ReportedError, toCliError, usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import {
  consumerOf,
  emptyManifest,
  findManifest,
  MANIFEST_NAME,
  readManifest,
  writeManifest,
} from "../manifest.ts";
import { stringOption } from "../options.ts";
import { type RepoNameSource, repoName } from "../repo-name.ts";
import {
  checkManifest,
  confirmationNeeded,
  describeSkip,
  projectList,
  reportUsage,
  SKIP_REMEDY,
  type UsageEntry,
  type UsageReport,
} from "../usage.ts";
import type { Command } from "./command.ts";

/** A name in the form of ADR 0026 (lowercase, `[a-z0-9-]`, at most 64 characters); if nothing usable remains, `default`. */
export function consumerFromDirectory(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return validConsumer(slug) ? slug : USAGE_DEFAULT_CONSUMER;
}

const FROM: Record<RepoNameSource, string> = {
  origin: "the address of the remote origin",
  repository: "the directory of the repository's main worktree",
  directory: "the current directory",
};

/** Where a project's settings unregister a consumer, with the labels of the English UI. */
const SIGN_OFF_HINT = `a project admin can sign it off in the project's settings ("Consumers", "Sign off")`;

export const init: Command = {
  name: "init",
  summary: `Create ${MANIFEST_NAME} here, the list of assets this repo uses`,
  usage: "init [--name <name>]",
  details: [
    "Options:",
    optionsHelp([
      [
        "--name <name>",
        "The name this repo reports under: a-z, 0-9 and -, 1 to 64 characters (default: the repository's name)",
      ],
      ["--yes", "Rename even though the old name is signed off (see below)"],
    ]),
    "",
    `Creates an empty ${MANIFEST_NAME} in the current directory, usually the root of a repo that uses assets from`,
    "Kiste (ADR 0023, 0026). It names the repo's consumer: Kiste keeps one list of used versions per project and",
    "consumer. Without --name the name is the repository's: the last part of the address of the remote origin",
    "(without .git), else the directory of the main worktree, else the current directory; so every checkout and",
    "worktree of a repo gets the same name. Run kiste init once in every repo that uses assets from Kiste, best as",
    "kiste init --name <repo>. From then on, kiste pull records every file it saves below this directory there, and",
    "kiste sync tells Kiste which versions the repo uses, under its name, for every project it has files from. Fails",
    `if a ${MANIFEST_NAME} already exists here or above (up to the root of the git repo).`,
    `With --name and an existing ${MANIFEST_NAME} (here or above), the repo is renamed without a gap: for every project`,
    "the file has reported to, the checked list (as kiste sync checks it) is reported under the new name first, and",
    "only then the old name reports an empty list there. The file gets the new name when at least one project moved.",
    "A project that could not be moved (HTTP 404 or 403, or another error) keeps the old name's list; a message on",
    "stderr names it, and the command exits with 1. The same name changes nothing. Because the old name is signed",
    `off, a rename of a ${MANIFEST_NAME} that has reported to a project reports nothing and fails with code confirm`,
    `unless --yes is given: ${MANIFEST_NAME} comes with the repo, and one from a stranger's repo must not sign off`,
    "a consumer with your token. A",
    `${MANIFEST_NAME} without a name (from before ADR 0026) reports as "${USAGE_DEFAULT_CONSUMER}".`,
    "With --json the output is {path, consumer}, on a rename also {previous, missing, modified, moved, skipped}.",
  ].join("\n"),
  options: { name: { type: "string" }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw usageError("init takes no arguments.");
    const given = stringOption(values, "name");
    if (given !== undefined && !validConsumer(given)) {
      throw usageError(
        "--name: use 1 to 64 characters of a-z, 0-9 and - (no capitals, no spaces).",
      );
    }
    const dir = resolve(".");
    // Like `pull` and `sync`: the nearest `kiste.json` here or above; a second one below would split the list.
    const found = await findManifest(dir);
    if (!found) {
      const file = join(dir, MANIFEST_NAME);
      const derived = given === undefined ? await repoName(dir) : undefined;
      const consumer = given ?? consumerFromDirectory(derived?.name ?? "");
      await writeManifest(file, { ...emptyManifest(), consumer });
      ctx.out.result(
        { path: file, consumer },
        [
          `Created ${file} for the consumer ${plain(consumer)}${derived ? ` (from ${FROM[derived.source]})` : ""}.`,
          "Every checkout and worktree of this repo should report under the same name; to choose another: kiste init --name <name>.",
          "Fetch assets with kiste pull <project/asset> -o <path>, then run kiste sync after every change.",
        ].join("\n"),
      );
      if (consumer === USAGE_DEFAULT_CONSUMER && given === undefined) {
        ctx.out.alert(
          `"${plain(derived?.name ?? "")}" gives no usable name, so this repo reports as "${USAGE_DEFAULT_CONSUMER}": two repos that report as "${USAGE_DEFAULT_CONSUMER}" for the same project overwrite each other's list. Name it with kiste init --name <repo>.`,
        );
      }
      return;
    }
    if (given === undefined) {
      throw new CliError(
        "exists",
        `${found} already exists. To rename its consumer: kiste init --name <name>.`,
      );
    }

    const file = found;
    const manifest = await readManifest(file);
    const previous = consumerOf(manifest);
    if (given === previous) {
      ctx.out.result(
        {
          path: file,
          consumer: given,
          previous,
          missing: [],
          modified: [],
          moved: [],
          skipped: [],
        },
        `${file} already reports as ${plain(given)}. Nothing changed.`,
      );
      return;
    }
    if (manifest.projects.length === 0) {
      await writeManifest(file, { ...manifest, consumer: given });
      ctx.out.result(
        {
          path: file,
          consumer: given,
          previous,
          missing: [],
          modified: [],
          moved: [],
          skipped: [],
        },
        `${file} now names the consumer ${plain(given)}.`,
      );
      return;
    }

    // Per project, first report under the new name, then unregister the old one: so no asset is "no longer in game" in
    // between. A project that does not move keeps the old name's list.
    const { kept, missing, modified, byProject } = await checkManifest(file, manifest);
    if (values.yes !== true) {
      const empty = manifest.projects.filter((p) => (byProject.get(p)?.length ?? 0) === 0);
      throw confirmationNeeded(
        `init --name would sign off ${plain(previous)} in ${projectList(manifest.projects)} and report this repo's list there as ${plain(given)}${empty.length > 0 ? ` (an empty list to ${projectList(empty)})` : ""}.`,
        { consumer: previous, empty, signOff: previous },
      );
    }
    const connection = await resolveConnection(ctx);
    const client = createApiClient(ctx, connection);
    type Attempt = UsageReport | { ok: false; error: unknown };
    const attempt = async (
      project: string,
      consumer: string,
      entries: UsageEntry[],
    ): Promise<Attempt> => {
      try {
        return await reportUsage(connection, client, project, consumer, entries);
      } catch (error) {
        return { ok: false, error };
      }
    };
    const reason = (failure: Exclude<Attempt, { ok: true }>) =>
      "error" in failure ? toCliError(failure.error).message : describeSkip(failure);

    const moved: string[] = [];
    const skipped: { project: string; reason: string; skip: boolean }[] = [];
    const lingering: { project: string; reason: string }[] = [];
    let firstError: unknown;
    for (const project of manifest.projects) {
      const report = await attempt(project, given, byProject.get(project) ?? []);
      if (!report.ok) {
        if ("error" in report) firstError ??= report.error;
        skipped.push({ project, reason: reason(report), skip: !("error" in report) });
        continue;
      }
      moved.push(project);
      const off = await attempt(project, previous, []);
      if (!off.ok) lingering.push({ project, reason: reason(off) });
    }
    // Nothing moved: the file stays, the command can be repeated.
    if (moved.length === 0 && firstError !== undefined) throw firstError;

    const written = moved.length > 0;
    if (written) {
      await writeManifest(file, {
        ...manifest,
        consumer: given,
        assets: kept.map(({ state: _, ...e }) => e),
      });
    }
    const current = written ? given : previous;
    ctx.out.result(
      {
        path: file,
        consumer: current,
        previous,
        missing,
        modified,
        moved,
        skipped: skipped.map((s) => s.project),
      },
      [
        ...(written ? missing.map((p) => `Missing, no longer in the game: ${plain(p)}`) : []),
        ...(written ? modified.map((p) => `Modified in the repo: ${plain(p)}`) : []),
        ...moved.map(
          (p) =>
            `${plain(p)}: ${byProject.get(p)?.length ?? 0} in the game as ${plain(given)}${lingering.some((l) => l.project === p) ? "" : `; signed off ${plain(previous)}`}.`,
        ),
        written
          ? `${file} now names the consumer ${plain(given)}.`
          : `${file} still names the consumer ${plain(previous)}: no project could be moved.`,
      ].join("\n"),
    );
    // On stderr in every mode, including --quiet and --json.
    for (const s of skipped) {
      ctx.out.alert(
        written
          ? `Could not report ${plain(s.project)} as ${plain(given)} (${s.reason}): ${plain(previous)} keeps its list there, while kiste sync now reports as ${plain(given)}. Once the token reaches the project, run kiste sync, and ${SIGN_OFF_HINT} for ${plain(previous)}.${s.skip ? ` ${SKIP_REMEDY}` : ""}`
          : `Could not report ${plain(s.project)} as ${plain(given)} (${s.reason}): ${plain(previous)} keeps its list there.${s.skip ? ` ${SKIP_REMEDY}` : ""}`,
      );
    }
    for (const l of lingering) {
      ctx.out.alert(
        `Reported ${plain(l.project)} as ${plain(given)}, but could not sign off ${plain(previous)} there (${l.reason}): its list stays until ${SIGN_OFF_HINT}.`,
      );
    }
    const failed = skipped.length + lingering.length;
    if (failed > 0) {
      throw new ReportedError(
        "skipped",
        `Could not move ${previous} to ${given} in ${failed} project${failed === 1 ? "" : "s"}.`,
      );
    }
  },
};

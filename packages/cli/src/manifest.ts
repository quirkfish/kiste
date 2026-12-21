// `kiste.json` in the consumer's repository (ADR 0023): which file comes from which version. `kiste init` creates it,
// `kiste pull` adds entries, `kiste sync` checks the files and reports the list to Kiste.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { USAGE_DEFAULT_CONSUMER, validConsumer } from "@kiste/core";
import { CliError } from "./errors.ts";

export const MANIFEST_NAME = "kiste.json";

export type ManifestEntry = { path: string; ref: string; version: number; sha256: string };
/**
 * `projects`: the Kiste projects `sync` has already reported to. They get a (possibly empty) list even when their last
 * asset has disappeared from `kiste.json`.
 */
export type Manifest = {
  version: 1;
  /** The name `sync` reports under (ADR 0026). If missing (a file from before ADR 0026), `default` applies; the file is not rewritten. */
  consumer?: string;
  projects: string[];
  assets: ManifestEntry[];
};

/** The consumer of a `kiste.json`: its name, `default` without a name. */
export const consumerOf = (manifest: Manifest): string =>
  manifest.consumer ?? USAGE_DEFAULT_CONSUMER;

/**
 * Hint for a `kiste.json` without a name, once per run of `sync` and `pull` via `Output.alert`: `default` is the list
 * that all files without a name share.
 */
export const UNNAMED_NOTE = `This repo's ${MANIFEST_NAME} has no consumer name, so it reports as "${USAGE_DEFAULT_CONSUMER}": two repos that report as "${USAGE_DEFAULT_CONSUMER}" for the same project overwrite each other's list. Name it with kiste init --name <repo>.`;

export const emptyManifest = (): Manifest => ({ version: 1, projects: [], assets: [] });

/** A path in `kiste.json`: relative, with `/`, without `.`/`..` parts. */
export function validManifestPath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !/^[A-Za-z]:/.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/**
 * The nearest `kiste.json` from `dir` upwards, or `undefined`. The search ends at the root of the Git repository (the
 * directory with `.git`): a `kiste.json` from a parent directory does not belong to this repository. It also ends at the
 * first directory that does not belong to `uid` (the user running the CLI; on Windows, where Node knows no owner, there
 * is no such check): outside a repository it would otherwise go up to `/` and could take a `kiste.json` another user put
 * into `/tmp` or a shared directory, whose consumer and projects `sync` would then report to with this user's token.
 */
export async function findManifest(
  dir: string,
  uid: number | undefined = process.getuid?.(),
): Promise<string | undefined> {
  let current = resolve(dir);
  for (;;) {
    if (uid !== undefined) {
      const owner = await stat(current).then(
        (info) => info.uid,
        () => undefined,
      );
      if (owner !== uid) return undefined;
    }
    const candidate = join(current, MANIFEST_NAME);
    if (await exists(candidate)) return candidate;
    if (await exists(join(current, ".git"))) return undefined;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** Reads and checks `kiste.json`; an error in it aborts instead of silently losing entries. */
export async function readManifest(file: string): Promise<Manifest> {
  const bad = (why: string) =>
    new CliError("manifest", `${file} is not a valid kiste.json: ${why}.`);
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw bad("no JSON");
  }
  const m = data as Partial<Manifest> | null;
  if (m?.version !== 1 || !Array.isArray(m.assets))
    throw bad('expected {"version": 1, "assets": [...]}');
  if (m.consumer !== undefined && (typeof m.consumer !== "string" || !validConsumer(m.consumer))) {
    throw bad('"consumer" must be 1 to 64 characters of a-z, 0-9 and -');
  }
  const projects = Array.isArray(m.projects) ? m.projects.filter((p) => typeof p === "string") : [];
  for (const e of m.assets) {
    if (
      typeof e?.path !== "string" ||
      !validManifestPath(e.path) ||
      typeof e.ref !== "string" ||
      !/^[^/\s]+\/[^/\s]+$/.test(e.ref) ||
      !Number.isInteger(e.version) ||
      e.version < 1 ||
      typeof e.sha256 !== "string"
    ) {
      throw bad(`invalid entry ${JSON.stringify(e)}`);
    }
  }
  return {
    version: 1,
    ...(m.consumer === undefined ? {} : { consumer: m.consumer }),
    projects,
    assets: m.assets,
  };
}

/** Writes `kiste.json` atomically (temp file next to it, then rename), entries sorted by path. */
export async function writeManifest(file: string, manifest: Manifest): Promise<void> {
  const sorted: Manifest = {
    version: 1,
    ...(manifest.consumer === undefined ? {} : { consumer: manifest.consumer }),
    projects: [...new Set(manifest.projects)].sort(),
    assets: [...manifest.assets].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
  const temporary = join(dirname(file), `.kiste-${randomBytes(4).toString("hex")}.part`);
  try {
    await writeFile(temporary, `${JSON.stringify(sorted, null, 2)}\n`, { flag: "wx" });
    await rename(temporary, file);
  } catch (err) {
    await rm(temporary, { force: true }).catch(() => {});
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    throw new CliError("file", `Cannot write ${file} (${code ?? "unknown error"}).`);
  }
}

/** The path of `target` relative to `kiste.json` with `/`, or `undefined` if it lies outside. */
export function manifestPathOf(file: string, target: string): string | undefined {
  const rel = relative(dirname(file), resolve(target));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  const path = rel.split(sep).join("/");
  return validManifestPath(path) ? path : undefined;
}

/** SHA-256 of a file, streamed. */
export async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/**
 * Adds a fetched file to the nearest `kiste.json` above it (or replaces the entry for the same path). Without a
 * `kiste.json` or for a file outside its directory: nothing, `undefined`. Otherwise the path in it and whether the file
 * has a name (`named`).
 */
export async function recordPull(
  target: string,
  entry: Omit<ManifestEntry, "path">,
): Promise<{ file: string; path: string; named: boolean } | undefined> {
  const file = await findManifest(dirname(resolve(target)));
  if (!file) return undefined;
  const path = manifestPathOf(file, target);
  if (!path) return undefined;
  const manifest = await readManifest(file);
  manifest.assets = [...manifest.assets.filter((e) => e.path !== path), { path, ...entry }];
  await writeManifest(file, manifest);
  return { file, path, named: manifest.consumer !== undefined };
}

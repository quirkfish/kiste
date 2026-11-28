// `kiste.json` im Repo des Verbrauchers (ADR 0023): welche Datei aus welcher Version stammt. `kiste init` legt sie an,
// `kiste pull` trägt ein, `kiste sync` prüft die Dateien und meldet die Liste an Kiste.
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
 * `projects`: die Kiste-Projekte, an die `sync` schon gemeldet hat. Sie bekommen auch dann eine (leere) Liste, wenn ihr
 * letztes Asset aus `kiste.json` verschwunden ist.
 */
export type Manifest = {
  version: 1;
  /** Name, unter dem `sync` meldet (ADR 0026). Fehlt er (Datei von vor ADR 0026), gilt `default`; sie wird nicht umgeschrieben. */
  consumer?: string;
  projects: string[];
  assets: ManifestEntry[];
};

/** Der Verbraucher einer `kiste.json`: ihr Name, ohne Namen `default`. */
export const consumerOf = (manifest: Manifest): string =>
  manifest.consumer ?? USAGE_DEFAULT_CONSUMER;

/**
 * Hinweis für eine `kiste.json` ohne Namen (#379), einmal je Lauf von `sync` und `pull` über `Output.alert`: `default` ist
 * die Liste, die sich alle Dateien ohne Namen teilen.
 */
export const UNNAMED_NOTE = `This repo's ${MANIFEST_NAME} has no consumer name, so it reports as "${USAGE_DEFAULT_CONSUMER}": two repos that report as "${USAGE_DEFAULT_CONSUMER}" for the same project overwrite each other's list. Name it with kiste init --name <repo>.`;

export const emptyManifest = (): Manifest => ({ version: 1, projects: [], assets: [] });

/** Ein Pfad in `kiste.json`: relativ, mit `/`, ohne `.`/`..`-Teile. */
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
 * Die nächste `kiste.json` von `dir` aufwärts, oder `undefined`. Die Suche endet an der Wurzel des Git-Repos (dem
 * Verzeichnis mit `.git`): Eine `kiste.json` aus einem Elternverzeichnis gehört nicht zu diesem Repo.
 */
export async function findManifest(dir: string): Promise<string | undefined> {
  let current = resolve(dir);
  for (;;) {
    const candidate = join(current, MANIFEST_NAME);
    if (await exists(candidate)) return candidate;
    if (await exists(join(current, ".git"))) return undefined;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** Liest und prüft `kiste.json`; ein Fehler darin bricht ab, statt still Einträge zu verlieren. */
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

/** Schreibt `kiste.json` atomar (Temp-Datei daneben, dann umbenennen), Einträge nach Pfad sortiert. */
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

/** Der Pfad von `target` relativ zu `kiste.json` mit `/`, oder `undefined`, wenn er außerhalb liegt. */
export function manifestPathOf(file: string, target: string): string | undefined {
  const rel = relative(dirname(file), resolve(target));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  const path = rel.split(sep).join("/");
  return validManifestPath(path) ? path : undefined;
}

/** SHA-256 einer Datei, gestreamt. */
export async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/**
 * Trägt eine geholte Datei in die nächste `kiste.json` über ihr ein (oder ersetzt den Eintrag für denselben Pfad).
 * Ohne `kiste.json` oder für eine Datei außerhalb ihres Verzeichnisses: nichts, `undefined`. Sonst der Pfad darin und
 * ob die Datei einen Namen hat (`named`).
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

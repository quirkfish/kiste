// Optionen eines Befehls lesen und prüfen: `parseArgs` liefert nur Texte, die Befehle wollen Zahlen, Auswahl und JSON.
import { readFile } from "node:fs/promises";
import { normalizeTag } from "@kiste/core";
import type { CommandArgs } from "./commands/command.ts";
import { usageError } from "./errors.ts";

type Values = CommandArgs["values"];

/** Ein Textwert, wenn die Option angegeben wurde. */
export function stringOption(values: Values, name: string): string | undefined {
  const value = values[name];
  return typeof value === "string" ? value : undefined;
}

/** Alle Werte einer Option, die mehrfach vorkommen darf (`multiple: true`). */
export function stringsOption(values: Values, name: string): string[] {
  const value = values[name];
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
}

/** Eine ganze Zahl von `min` bis `max`; sonst ein Aufruffehler. */
export function integerOption(
  values: Values,
  name: string,
  range: { min: number; max?: number },
): number | undefined {
  const raw = stringOption(values, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < range.min || (range.max !== undefined && value > range.max)) {
    const bounds =
      range.max === undefined ? `${range.min} or more` : `${range.min} to ${range.max}`;
    throw usageError(`--${name} must be a whole number from ${bounds}, not "${raw}".`);
  }
  return value;
}

// Datum oder Zeitpunkt mit Zeitzone (`Z` oder Abweichung); ohne Zone wäre er je nach Rechner ein anderer.
const ISO_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

/**
 * Ein Zeitpunkt aus einer Option, als UTC-Zeit in ISO-Schreibweise (`2026-10-19T08:00:00.000Z`, was der Server annimmt):
 * ein Datum (0 Uhr UTC) oder ein Zeitpunkt mit Zeitzone. Ein Datum, das es nicht gibt (30. Februar), ist ein Fehler.
 */
export function timeOption(values: Values, name: string): string | undefined {
  const raw = stringOption(values, name);
  if (raw === undefined) return undefined;
  const parts = ISO_TIME.exec(raw);
  const [year, month, day] = [Number(parts?.[1]), Number(parts?.[2]), Number(parts?.[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  const time = new Date(raw);
  if (
    !parts ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    Number.isNaN(time.getTime())
  ) {
    throw usageError(
      `--${name} must be a date or a time with a time zone (e.g. 2026-10-19 or 2026-10-19T08:00:00Z), not "${raw}".`,
    );
  }
  return time.toISOString();
}

/** Ein Wert aus `allowed`; sonst ein Aufruffehler, der die Möglichkeiten nennt. */
export function choiceOption<T extends string>(
  values: Values,
  name: string,
  allowed: readonly T[],
): T | undefined {
  const raw = stringOption(values, name);
  if (raw === undefined) return undefined;
  const choice = allowed.find((candidate) => candidate === raw);
  if (choice === undefined) {
    throw usageError(`--${name} must be one of ${allowed.join(", ")}, not "${raw}".`);
  }
  return choice;
}

/**
 * Ein Text aus einer Option: `<text>` oder `@datei` (deren Inhalt ohne Leerraum am Ende). Die Meldung des Dateisystems
 * steht nie in der Ausgabe, denn sie zitiert Stücke der Eingabe.
 */
export async function textOption(values: Values, name: string): Promise<string | undefined> {
  const raw = stringOption(values, name);
  if (raw === undefined || !raw.startsWith("@")) return raw;
  const path = raw.slice(1);
  try {
    return (await readFile(path, "utf8")).trimEnd();
  } catch {
    throw usageError(`--${name}: cannot read the file "${path}".`);
  }
}

/**
 * Die Tags einer Option, die mehrfach vorkommen darf, normalisiert wie am Server (`normalizeTag`) und ohne Doppelte, in
 * der Reihenfolge der Angabe. Ein ungültiger Tag ist ein Aufruffehler, bevor etwas gesendet wird.
 */
export function tagsOption(values: Values, name: string): string[] {
  const tags = stringsOption(values, name).map((tag) => {
    try {
      return normalizeTag(tag);
    } catch {
      const shown = tag.length > 40 ? `${tag.slice(0, 40)}…` : tag;
      throw usageError(
        `--${name}: "${shown}" is not a valid tag. Use letters, digits, "_" and "-", parts separated by "/" (e.g. stil/rost), at most 100 characters.`,
      );
    }
  });
  return [...new Set(tags)];
}

/** Ergebnis von `parseJson`: der Wert, oder warum es keiner ist. */
export type ParsedJson =
  | { ok: true; value: unknown }
  | { ok: false; problem: "syntax" }
  | { ok: false; problem: "unsafe-integer"; digits: string };

/**
 * JSON lesen, ohne dass eine ganze Zahl über 2^53 stillschweigend gerundet wird (`JSON.parse` macht aus `2^53 + 1` die
 * Nachbarzahl): Ein ComfyUI-Seed hat bis zu 64 Bit, und ein falscher Seed ist schlimmer als ein Fehler. Solche Zahlen
 * gehören als Zeichenkette in die Eingabe. Die Meldung von `JSON.parse` wird nie weitergegeben (sie zitiert die Eingabe).
 */
export function parseJson(text: string): ParsedJson {
  let unsafe: string | undefined;
  let value: unknown;
  try {
    // `source` ist der Text der Zahl; er fehlt an Werten, die keine Zahl sind, und bei Arrays und Objekten.
    value = JSON.parse(text, (_key, parsed: unknown, context?: { source?: string }) => {
      const source = context?.source;
      if (
        unsafe === undefined &&
        typeof parsed === "number" &&
        source !== undefined &&
        /^-?\d+$/.test(source) &&
        !Number.isSafeInteger(parsed)
      ) {
        unsafe = source;
      }
      return parsed;
    });
  } catch {
    return { ok: false, problem: "syntax" };
  }
  return unsafe === undefined
    ? { ok: true, value }
    : { ok: false, problem: "unsafe-integer", digits: unsafe };
}

/** Die Fehlermeldung zu einer ganzen Zahl über 2^53; `where` sagt, wo sie steht (`--meta`, `--provenance-from: line 3`). */
export const unsafeIntegerMessage = (where: string, digits: string) =>
  `${where} has the integer ${digits.length > 40 ? `${digits.slice(0, 40)}…` : digits}, which is too large to be kept exactly (above 2^53). Write such numbers, e.g. a seed, as strings: "seed": "${digits.length > 40 ? "…" : digits}".`;

/**
 * Ein JSON-Objekt aus einer Option: `<json>` oder `@datei`. Die Meldung von `JSON.parse` und die des Dateisystems stehen
 * nie in der Ausgabe, denn sie zitieren Stücke der Eingabe.
 */
export async function jsonObjectOption(
  values: Values,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  const raw = stringOption(values, name);
  const text = await textOption(values, name);
  if (raw === undefined || text === undefined) return undefined;
  const result = parseJson(text);
  if (!result.ok && result.problem === "unsafe-integer") {
    throw usageError(unsafeIntegerMessage(`--${name}`, result.digits));
  }
  if (!result.ok) {
    throw usageError(
      `--${name} is not valid JSON${raw.startsWith("@") ? ` (in ${raw.slice(1)})` : ""}. Pass a JSON object or @file.`,
    );
  }
  const parsed = result.value;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError(`--${name} must be a JSON object, e.g. '{"tool": "blender"}'.`);
  }
  return parsed as Record<string, unknown>;
}

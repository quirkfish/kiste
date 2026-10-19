// Optionen eines Befehls lesen und prüfen: `parseArgs` liefert nur Texte, die Befehle wollen Zahlen, Auswahl und JSON.
import { readFile } from "node:fs/promises";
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
 * Ein JSON-Objekt aus einer Option: `<json>` oder `@datei`. Die Meldung von `JSON.parse` und die des Dateisystems stehen
 * nie in der Ausgabe, denn sie zitieren Stücke der Eingabe.
 */
export async function jsonObjectOption(
  values: Values,
  name: string,
): Promise<Record<string, unknown> | undefined> {
  const raw = stringOption(values, name);
  if (raw === undefined) return undefined;
  let text = raw;
  if (raw.startsWith("@")) {
    const path = raw.slice(1);
    try {
      text = await readFile(path, "utf8");
    } catch {
      throw usageError(`--${name}: cannot read the file "${path}".`);
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw usageError(
      `--${name} is not valid JSON${raw.startsWith("@") ? ` (in ${raw.slice(1)})` : ""}. Pass a JSON object or @file.`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw usageError(`--${name} must be a JSON object, e.g. '{"tool": "blender"}'.`);
  }
  return parsed as Record<string, unknown>;
}

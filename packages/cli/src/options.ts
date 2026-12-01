// Reading and checking a command's options: `parseArgs` returns only strings, the commands want numbers, choices and JSON.
import { readFile } from "node:fs/promises";
import { normalizeTag } from "@kiste/core";
import type { CommandArgs } from "./commands/command.ts";
import { usageError } from "./errors.ts";

type Values = CommandArgs["values"];

/** A string value, if the option was given. */
export function stringOption(values: Values, name: string): string | undefined {
  const value = values[name];
  return typeof value === "string" ? value : undefined;
}

/** All values of an option that may occur more than once (`multiple: true`). */
export function stringsOption(values: Values, name: string): string[] {
  const value = values[name];
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
}

/** An integer from `min` to `max`; otherwise a usage error. */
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

// A date or a point in time with a time zone (`Z` or an offset); without a zone it would differ from machine to machine.
const ISO_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

/**
 * A point in time from an option, as UTC in ISO notation (`2026-10-19T08:00:00.000Z`, which the server accepts): a date
 * (midnight UTC) or a point in time with a time zone. A date that does not exist (30 February) is an error.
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

/** A value from `allowed`; otherwise a usage error that names the choices. */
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
 * A text from an option: `<text>` or `@file` (its content without trailing whitespace). The file system's message never
 * appears in the output, because it quotes pieces of the input.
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
 * The tags of an option that may occur more than once, normalised as on the server (`normalizeTag`) and without
 * duplicates, in the order given. An invalid tag is a usage error before anything is sent.
 */
export function tagsOption(values: Values, name: string): string[] {
  const tags = stringsOption(values, name).map((tag) => {
    try {
      return normalizeTag(tag);
    } catch {
      const shown = tag.length > 40 ? `${tag.slice(0, 40)}…` : tag;
      throw usageError(
        `--${name}: "${shown}" is not a valid tag. Use letters, digits, "_" and "-", parts separated by "/" (e.g. style/rust), at most 100 characters.`,
      );
    }
  });
  return [...new Set(tags)];
}

/** Result of `parseJson`: the value, or why there is none. */
export type ParsedJson =
  | { ok: true; value: unknown }
  | { ok: false; problem: "syntax" }
  | { ok: false; problem: "unsafe-integer"; digits: string };

/**
 * Reads JSON without silently rounding an integer above 2^53 (`JSON.parse` turns `2^53 + 1` into its neighbour): a
 * ComfyUI seed has up to 64 bits, and a wrong seed is worse than an error. Such numbers belong in the input as strings.
 * The message of `JSON.parse` is never passed on (it quotes the input).
 */
export function parseJson(text: string): ParsedJson {
  let unsafe: string | undefined;
  let value: unknown;
  try {
    // `source` is the text of the number; it is missing for values that are not numbers, and for arrays and objects.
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

/** The error message for an integer above 2^53; `where` says where it is (`--meta`, `--provenance-from: line 3`). */
export const unsafeIntegerMessage = (where: string, digits: string) =>
  `${where} has the integer ${digits.length > 40 ? `${digits.slice(0, 40)}…` : digits}, which is too large to be kept exactly (above 2^53). Write such numbers, e.g. a seed, as strings: "seed": "${digits.length > 40 ? "…" : digits}".`;

/**
 * A JSON object from an option: `<json>` or `@file`. Neither the message of `JSON.parse` nor that of the file system
 * appears in the output, because they quote pieces of the input.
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

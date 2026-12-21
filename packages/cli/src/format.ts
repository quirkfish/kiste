// Human-readable output: tables with aligned columns, sizes, points in time. No table library.
import type { Anchor, AnchorPx } from "@kiste/core/anchors";

// Characters that control a terminal or hide and reorder text: C0 including ESC (colours, cursor, window title), DEL,
// C1 (including the 8-bit command introducer U+009B), line and paragraph separators (U+2028, U+2029), every format
// character (`\p{Cf}`: zero-width and direction characters, U+00AD, U+FEFF, the interlinear annotation characters
// U+FFF9 to U+FFFB, the musical and shorthand format controls, the tag characters U+E0000 to U+E007F in which text can
// be hidden) and every character Unicode lets a renderer draw as nothing (`\p{Default_Ignorable_Code_Point}`: the
// variation selectors, the combining grapheme joiner U+034F, the Hangul and Khmer fillers), plus the blank Braille
// pattern U+2800, which looks like a space but is a letter. Names, notes, comments and error messages come from other
// users, agents and the server: they must not control the reader's terminal or carry text the reader cannot see.
const HIDDEN = "\\u007f-\\u009f\\u2028\\u2029\\u2800\\p{Cf}\\p{Default_Ignorable_Code_Point}";
const CONTROL_CHARACTERS = new RegExp(`[\\u0000-\\u001f${HIDDEN}]`, "gu");
const HIDDEN_CHARACTERS = new RegExp(`[${HIDDEN}]`, "gu");

/** Text from data for a table cell or line: control characters (line breaks included) become spaces. */
export const plain = (text: string): string => text.replace(CONTROL_CHARACTERS, " ");

const hex = (code: number, width: number) => code.toString(16).padStart(width, "0");

/**
 * Text for a terminal: control and hiding characters show up visibly as `\x1b`, `‮` etc. instead of taking effect.
 * Tab and, with `keepLines`, line breaks stay (multi-line result); a message is one line.
 */
export function escapeControl(text: string, keepLines: boolean): string {
  return text.replace(CONTROL_CHARACTERS, (char) => {
    if (char === "\t" || (keepLines && char === "\n")) return char;
    if (char === "\n") return "\\n";
    if (char === "\r") return "\\r";
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0xff) return `\\x${hex(code, 2)}`;
    return code <= 0xffff ? `\\u${hex(code, 4)}` : `\\u{${code.toString(16)}}`;
  });
}

/**
 * JSON text for a terminal: the hiding characters (which `JSON.stringify` does not escape, unlike those from C0) appear
 * as `\uXXXX` in the strings. For a parser it is the same JSON value.
 */
export function escapeJsonText(json: string): string {
  return json.replace(HIDDEN_CHARACTERS, (char) =>
    Array.from({ length: char.length }, (_, i) => `\\u${hex(char.charCodeAt(i), 4)}`).join(""),
  );
}

/**
 * Who wrote a comment beyond the handle (S-15): ` (agent, editor)`, ` (human, project_admin)`; empty for the admin token
 * and for a server that sends neither. A thread Kiste wrote itself gets ` [from Kiste: pick]`: user text can imitate
 * the words but not this mark.
 */
export function writerNote(
  comment: { author: { kind?: string } | null; authorRole?: string | null },
  system?: string | null,
): string {
  const parts = [comment.author?.kind, comment.authorRole ?? undefined].filter(
    (part): part is string => typeof part === "string",
  );
  const who = parts.length > 0 ? ` (${parts.map(plain).join(", ")})` : "";
  return system ? `${who} [from Kiste: ${plain(system)}]` : who;
}

/** At most `max` characters, on one line, with `…` where it is cut. */
export function excerpt(text: string, max: number): string {
  const line = plain(text).replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** The maximum length of an asset's description in the output (`excerpt`); `kiste show` shows it in full. */
export const DESCRIPTION_EXCERPT = 160;

/**
 * Columns aligned, separated by two spaces; the last column runs free, so that long names leave no trailing spaces.
 * Cells go through `plain`. `notes[i]`, if not empty, is indented on a line of its own below `rows[i]` (text that would
 * make a column too wide, e.g. a description).
 */
export function renderTable(header: string[], rows: string[][], notes: string[] = []): string {
  const cells = [header, ...rows].map((row) => row.map(plain));
  const widths = header.map((_, column) =>
    Math.max(...cells.map((row) => row[column]?.length ?? 0)),
  );
  return cells
    .flatMap((row, i) => {
      const line = row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0),
        )
        .join("  ")
        .trimEnd();
      const note = notes[i - 1];
      return note ? [line, `  ${plain(note)}`] : [line];
    })
    .join("\n");
}

/** `1234567` becomes `1.2 MB` (steps of 1024, like `ls -h`). */
export function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** `2026-10-19T12:34:56.789Z` becomes `2026-10-19 12:34` (UTC; the column headers say so). */
export const formatTime = (iso: string): string => plain(iso.slice(0, 16).replace("T", " "));

/**
 * A set's provenance chain (ADR 0014) the way `kiste set create --derived-from` takes it: `space/run-1#3,#11 (Run 1)`,
 * several sets separated by `; `. The sets are in the order in which they first occur.
 */
export function formatDerivedFrom(chain: { ref: string; number: number; name: string }[]): string {
  const sets = new Map<string, { name: string; numbers: number[] }>();
  for (const { ref, number, name } of chain) {
    const set = sets.get(ref) ?? { name, numbers: [] };
    set.numbers.push(number);
    sets.set(ref, set);
  }
  return [...sets]
    .map(([ref, { name, numbers }]) => `${plain(ref)}#${numbers.join(",#")} (${plain(name)})`)
    .join("; ");
}

/** The first digits of a SHA-256, for recognition. */
export const shortHash = (sha256: string): string => plain(sha256.slice(0, 12));

/** A number with at most three decimals and no superfluous zeros: `0.609375` becomes `0.609`, `1` stays `1`. */
const decimal = (value: number): string => String(Number(value.toFixed(3)));

/** Seconds as `m:ss` (from one hour `h:mm:ss`), fractions down to hundredths: `42.5` becomes `0:42.5`. */
function clock(seconds: number): string {
  const hundredths = Math.round(seconds * 100);
  const whole = Math.floor(hundredths / 100);
  const cs = hundredths % 100;
  const fraction = cs === 0 ? "" : `.${String(cs).padStart(2, "0").replace(/0$/, "")}`;
  const [hours, minutes, secs] = [
    Math.floor(whole / 3600),
    Math.floor(whole / 60) % 60,
    whole % 60,
  ];
  const ss = `${String(secs).padStart(2, "0")}${fraction}`;
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}` : `${minutes}:${ss}`;
}

function where(anchor: Anchor): string {
  switch (anchor.kind) {
    case "point": {
      const xy = `x ${decimal(anchor.x)} · y ${decimal(anchor.y)}`;
      return anchor.t === undefined ? xy : `${xy} · t ${clock(anchor.t)}`;
    }
    case "rect":
      return `x ${decimal(anchor.x)} · y ${decimal(anchor.y)} · w ${decimal(anchor.w)} · h ${decimal(anchor.h)}`;
    case "time":
      return anchor.to === undefined
        ? clock(anchor.from)
        : `${clock(anchor.from)}-${clock(anchor.to)}`;
    case "lines":
      return anchor.to === undefined || anchor.to === anchor.from
        ? `line ${anchor.from}`
        : `lines ${anchor.from}-${anchor.to}`;
    case "surface": {
      const [x, y, z] = anchor.position.map(decimal);
      const position = `x ${x} y ${y} z ${z} m`;
      return anchor.node === undefined ? position : `node ${plain(anchor.node)} · ${position}`;
    }
    default:
      // A kind this CLI does not know (a newer server): better show it raw than abort the feedback.
      return plain(JSON.stringify(anchor));
  }
}

/**
 * Where a comment points, in one line without pixels and quote: `x 0.61 · y 0.56`, `0:42-0:48`, `lines 12-14`,
 * `node Hull_Aft · x 1.24 y 0.31 z -0.4 m`. Normalised like the anchor itself (image 0–1 from the top left, times
 * `m:ss`, metres), with a dot as decimal separator and an ASCII hyphen in ranges, so that the output fits the input of
 * `kiste comment --at*`. Texts from the anchor (node, rendition) go through `plain`.
 */
export function formatAnchor(anchor: Anchor): string {
  return `${where(anchor)}${anchor.on === undefined ? "" : ` (on ${plain(anchor.on)})`}`;
}

/**
 * Like `formatAnchor`, plus what an agent needs to look it up: the server's pixels (`px 624/573`, for a rectangle also
 * `300×150`) and, for lines, the marked text, on one line and shortened.
 */
export function describeAnchor(anchor: Anchor, px: AnchorPx | null = null): string {
  const size = px?.w === undefined || px.h === undefined ? "" : `, ${px.w}×${px.h}`;
  const pixels = px ? ` (px ${px.x}/${px.y}${size})` : "";
  const quote =
    anchor.kind === "lines" && anchor.quote !== undefined ? `: “${excerpt(anchor.quote, 80)}”` : "";
  return `${formatAnchor(anchor)}${pixels}${quote}`;
}

/**
 * A hint from the server's upload response (`warnings`, codes of `UPLOAD_WARNING_CODES`) as a line for stderr; an
 * unknown code (a newer server) still shows as its code.
 */
export function uploadWarningLine(code: string, file: string): string {
  if (code === "model_without_thumbnail") {
    return `warning: ${plain(file)} is a 3D model without a thumb-256 rendition. Kiste does not render models, so it stays a cube icon in every list. Render square stills and push with --rendition thumb-256=<file> --rendition thumb-1024=<file> next time (agents: attach them with the MCP tool add_rendition).`;
  }
  return `warning: ${plain(file)}: ${plain(code)}`;
}

// Menschenlesbare Ausgabe: Tabellen mit ausgerichteten Spalten, Größen, Zeitpunkte. Keine Tabellen-Bibliothek.
import type { Anchor, AnchorPx } from "@kiste/core/anchors";

// Zeichen, die ein Terminal steuern oder Text verbergen und umordnen: C0 samt ESC (Farben, Cursor, Fenstertitel), DEL,
// C1 (auch der 8-Bit-Befehlsbeginn U+009B), Zero-Width und Richtungszeichen (U+200B bis U+200F, U+202A bis U+202E,
// U+2066 bis U+2069), Zeilen- und Absatztrenner (U+2028, U+2029), unsichtbare Formatzeichen (U+2060 bis U+206F, U+061C,
// U+FEFF) und die Tag-Zeichen (U+E0000 bis U+E007F), in denen sich Text verstecken lässt. Namen, Notizen, Kommentare
// und Fehlermeldungen kommen von anderen Benutzern, Agenten und dem Server und dürfen das Terminal des Lesers nicht steuern.
const HIDDEN =
  "\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff\\u{e0000}-\\u{e007f}";
const CONTROL_CHARACTERS = new RegExp(`[\\u0000-\\u001f${HIDDEN}]`, "gu");
const HIDDEN_CHARACTERS = new RegExp(`[${HIDDEN}]`, "gu");

/** Text aus Daten für eine Tabellenzelle oder Zeile: Steuerzeichen (auch Zeilenumbrüche) werden zu Leerzeichen. */
export const plain = (text: string): string => text.replace(CONTROL_CHARACTERS, " ");

const hex = (code: number, width: number) => code.toString(16).padStart(width, "0");

/**
 * Text für ein Terminal: Steuer- und versteckende Zeichen erscheinen sichtbar als `\x1b`, `\u202e` usw., statt zu wirken.
 * Tabulator und, mit `keepLines`, Zeilenumbruch bleiben (mehrzeiliges Ergebnis); eine Meldung ist eine Zeile.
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
 * JSON-Text für ein Terminal: Die versteckenden Zeichen (die `JSON.stringify` nicht schreibt, anders als die aus C0)
 * stehen als `\uXXXX` in den Zeichenketten. Für einen Parser ist das derselbe JSON-Wert.
 */
export function escapeJsonText(json: string): string {
  return json.replace(HIDDEN_CHARACTERS, (char) =>
    Array.from({ length: char.length }, (_, i) => `\\u${hex(char.charCodeAt(i), 4)}`).join(""),
  );
}

/** Höchstens `max` Zeichen, einzeilig, mit `…` bei einem Schnitt. */
export function excerpt(text: string, max: number): string {
  const line = plain(text).replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** So lang ist die Beschreibung eines Assets in der Ausgabe höchstens (`excerpt`); `kiste show` zeigt sie ganz. */
export const DESCRIPTION_EXCERPT = 160;

/**
 * Spalten ausgerichtet, durch zwei Leerzeichen getrennt; die letzte Spalte läuft frei, damit lange Namen keine
 * Leerzeichen am Zeilenende hinterlassen. Zellen laufen durch `plain`. `notes[i]` steht, wenn es nicht leer ist,
 * eingerückt in einer eigenen Zeile unter `rows[i]` (Text, der eine Spalte zu breit machte, etwa eine Beschreibung).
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

/** `1234567` wird `1.2 MB` (1024er-Schritte, wie `ls -h`). */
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

/** `2026-10-19T12:34:56.789Z` wird `2026-10-19 12:34` (UTC; die Spaltenköpfe sagen es). */
export const formatTime = (iso: string): string => plain(iso.slice(0, 16).replace("T", " "));

/**
 * Die Herkunftskette eines Sets (ADR 0014) so, wie `kiste set create --derived-from` sie nimmt: `space/lauf-1#3,#11 (Lauf 1)`,
 * mehrere Sets mit `; `. Die Reihenfolge der Sets ist die, in der sie zuerst vorkommen.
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

/** Die ersten Stellen eines SHA-256, zum Wiedererkennen. */
export const shortHash = (sha256: string): string => plain(sha256.slice(0, 12));

/** Eine Zahl mit höchstens drei Nachkommastellen und ohne überflüssige Nullen: `0.609375` wird `0.609`, `1` bleibt `1`. */
const decimal = (value: number): string => String(Number(value.toFixed(3)));

/** Sekunden als `m:ss` (ab einer Stunde `h:mm:ss`), Bruchteile bis auf Hundertstel: `42.5` wird `0:42.5`. */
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
      // Eine Art, die diese CLI nicht kennt (ein neuerer Server): lieber roh zeigen, als das Feedback abzubrechen.
      return plain(JSON.stringify(anchor));
  }
}

/**
 * Wohin ein Kommentar zeigt, in einer Zeile ohne Pixel und Zitat: `x 0.61 · y 0.56`, `0:42-0:48`, `lines 12-14`,
 * `node Hull_Aft · x 1.24 y 0.31 z -0.4 m`. Normiert wie der Anker selbst (Bild 0–1 von links oben, Zeiten `m:ss`, Meter),
 * mit Punkt als Dezimalzeichen und ASCII-Bindestrich im Bereich, damit die Ausgabe zur Eingabe von `kiste comment --at*`
 * passt. Texte aus dem Anker (Knoten, Rendition) laufen durch `plain`.
 */
export function formatAnchor(anchor: Anchor): string {
  return `${where(anchor)}${anchor.on === undefined ? "" : ` (on ${plain(anchor.on)})`}`;
}

/**
 * Wie `formatAnchor`, dazu was ein Agent braucht, um nachzusehen: die Pixel des Servers (`px 624/573`, bei einem Rechteck
 * auch `300×150`) und bei Zeilen der markierte Text, einzeilig und gekürzt.
 */
export function describeAnchor(anchor: Anchor, px: AnchorPx | null = null): string {
  const size = px?.w === undefined || px.h === undefined ? "" : `, ${px.w}×${px.h}`;
  const pixels = px ? ` (px ${px.x}/${px.y}${size})` : "";
  const quote =
    anchor.kind === "lines" && anchor.quote !== undefined ? `: “${excerpt(anchor.quote, 80)}”` : "";
  return `${formatAnchor(anchor)}${pixels}${quote}`;
}

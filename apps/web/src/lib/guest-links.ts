// Reine Regeln der Gast-Links in der Oberfläche (F-76, ADR 0019): Wahl des Ablaufs, Warnungen zur Adresse, Zustand als
// Abzeichen und wer widerrufen darf. Ohne React, damit `guest-links-lib.test.ts` sie direkt prüft.
import type { ShareLink, Version } from "@kiste/api";
import { gltfFormat, SHARE_LINK_DEFAULT_DAYS, type ShareLinkState } from "@kiste/core";

/** Wahl des Ablaufs in Tagen: nie „nie“ (der Server verlangt 1 bis `SHARE_LINK_MAX_DAYS`). */
export const GUEST_LINK_DAYS = [1, SHARE_LINK_DEFAULT_DAYS, 30, 90] as const;
export type GuestLinkDays = (typeof GUEST_LINK_DAYS)[number];
/** Vorbelegung des Ablaufs. */
export const GUEST_LINK_DEFAULT_DAYS: GuestLinkDays = SHARE_LINK_DEFAULT_DAYS;

/**
 * Warum sich ein Gast-Link nicht ohne Weiteres weitergeben lässt:
 * - `localhost`: Er zeigt auf diesen Rechner (`localhost`, `127.0.0.1`, `[::1]`, `*.localhost`); Gäste erreichen ihn nicht,
 *   `KISTE_PUBLIC_URL` stimmt nicht.
 * - `insecure`: `http:`; das Token im Pfad geht unverschlüsselt über die Leitung.
 * Beides kann zugleich gelten (`http://localhost`). Kein Fehler: Entwicklung und E2E laufen auf `localhost`.
 */
export type UrlWarning = "localhost" | "insecure";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Die Warnungen zu einer Adresse, `localhost` vor `insecure`. Vor dem Anlegen ist das die Adresse der Seite (die beste
 * Näherung an `KISTE_PUBLIC_URL`), danach der Link aus der Antwort des Servers. Eine Adresse, die sich nicht lesen lässt,
 * ergibt keine Warnung.
 */
export function urlWarnings(url: string): UrlWarning[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  const host = parsed.hostname.toLowerCase();
  const warnings: UrlWarning[] = [];
  if (LOCAL_HOSTS.has(host) || host.endsWith(".localhost")) warnings.push("localhost");
  if (parsed.protocol === "http:") warnings.push("insecure");
  return warnings;
}

/** Farbe des Abzeichens je Zustand: aktiv hervorgehoben, widerrufen rot, ruhend als Warnung, abgelaufen gedämpft. */
export const STATE_BADGE: Record<ShareLinkState, string | undefined> = {
  active: "bg-primary/10 text-primary",
  suspended: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  revoked: "bg-destructive/10 text-destructive",
  expired: undefined,
};

/** Lässt sich der Link noch widerrufen? Nur aktive und ruhende (ein ruhender lebte sonst wieder auf). */
export const revocable = (link: Pick<ShareLink, "state">) =>
  link.state === "active" || link.state === "suspended";

/**
 * Bietet die Oberfläche das Widerrufen an? Dem Ersteller, und wer das Projekt verwalten darf (Projekt-Admin, globale
 * Admins: `useCan(…, "manage")`). Komfort: Der Server entscheidet endgültig.
 */
export function mayRevoke(
  link: Pick<ShareLink, "createdBy" | "state">,
  me: { id: string } | null | undefined,
  mayManage: boolean,
): boolean {
  if (!revocable(link)) return false;
  return mayManage || (me != null && link.createdBy.id === me.id);
}

/** Bekommen Gäste mehr als die Hauptdatei? Nur bei einer `.gltf`-Hauptdatei: dann alle Dateien der Version (ADR 0019). */
export function sharesExtraFiles(version: Pick<Version, "files"> | undefined): boolean {
  const main = version?.files.find((file) => file.role === "main");
  return main !== undefined && gltfFormat(main) === "gltf";
}

/** Body von `POST /share-links`: das Etikett getrimmt (der Server trimmt auch). */
export function guestLinkBody(input: {
  assetId: string;
  version: number;
  expiresInDays: GuestLinkDays;
  label: string;
}) {
  return { ...input, label: input.label.trim() };
}

// Die Kamera, die mehrere 3D-Szenen teilen (Finale, F-26): Eine Szene ist aktiv, in ihr lebt die Kamera (sie läuft nach dem
// Wischen aus, und im Turntable dreht sie); sie veröffentlicht ihre Ansicht, und jede andere Szene stellt ihre Kamera darauf.
// Wer eine andere Szene anfasst (Ziehen, Rad, Tasten, die Fahrt zu einem Punkt), macht sie aktiv. Nur die aktive veröffentlicht:
// Eine zweite, die noch nachläuft, würde sonst mit jedem Bild die neue Bewegung überschreiben. Der Turntable ruht, solange
// jemand eine Szene hält. Ohne three.js und ohne React; die Szene selbst ruft `syncCamera` einmal je Bild (siehe
// `coupleCamera` in `model-anchor`).
import type { Look } from "@/lib/model-view";

/** Zwei Ansichten gelten als gleich, wenn kein Wert um mehr als diese Meter abweicht (Rundung der Fließkommazahlen). */
const EPSILON = 1e-9;
const same = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((value, i) => Math.abs(value - (b[i] ?? Number.NaN)) <= EPSILON);

export const sameLook = (a: Look, b: Look) =>
  same(a.position, b.position) && same(a.target, b.target);

/** Die Kopplung: Die Szenen des Finales melden sich mit einem Namen an (`join`) und weckt, wenn es etwas zu tun gibt. */
export type CameraLink = {
  /** Die zuletzt veröffentlichte Ansicht; ohne Wert hat noch niemand die Kamera bewegt. */
  readonly look: Look | undefined;
  /** Zählt die Veröffentlichungen: So merkt eine Szene, dass es etwas Neues gibt. */
  readonly version: number;
  /**
   * Meldet die Szene `token` an; `wake` ruft sie, wenn sie ein Bild zeichnen soll, `reset` stellt ihre Startansicht her.
   * Gibt zurück, wie sie sich abmeldet.
   */
  join(token: string, wake: () => void, reset?: () => void): () => void;
  /** Lebt die Kamera in dieser Szene? Anfangs die erste angemeldete; wer eine andere anfasst, macht sie aktiv (`activate`). */
  isActive(token: string): boolean;
  /** Macht die Szene `token` aktiv und weckt alle: Die bisherige hört auf, Kamera und Turntable zu führen, die neue beginnt. */
  activate(token: string): void;
  /** Eine Szene hält die Kamera (Zeiger gedrückt, Punkt wird gesetzt): Der Turntable ruht, bis alle losgelassen haben. */
  hold(token: string, on: boolean): void;
  /** Hält gerade irgendeine Szene die Kamera? */
  readonly held: boolean;
  /** Veröffentlicht die Ansicht von `token` und weckt alle anderen. */
  publish(token: string, look: Look): void;
  /** Stellt die Startansicht her: Die aktive Szene setzt ihre Kamera zurück, die anderen folgen ihr. */
  reset(): void;
};

export function createCameraLink(): CameraLink {
  const members = new Map<string, { wake: () => void; reset?: () => void }>();
  const holders = new Set<string>();
  let look: Look | undefined;
  let version = 0;
  /** Die Szene, die zuletzt angefasst wurde; ohne Wert oder nach ihrem Abgang gilt die erste angemeldete. */
  let active: string | undefined;
  const wakeAll = (except?: string) => {
    for (const [token, { wake }] of members) if (token !== except) wake();
  };
  const activeToken = () =>
    active !== undefined && members.has(active) ? active : members.keys().next().value;

  return {
    get look() {
      return look;
    },
    get version() {
      return version;
    },
    get held() {
      return holders.size > 0;
    },
    join(token, wake, reset) {
      members.set(token, { wake, reset });
      return () => {
        members.delete(token);
        holders.delete(token);
        // War es die aktive Szene, übernimmt die nächste Kamera und Turntable; dafür muss sie ein Bild zeichnen.
        wakeAll();
      };
    },
    isActive: (token) => activeToken() === token,
    activate(token) {
      if (!members.has(token) || activeToken() === token) return;
      active = token;
      wakeAll();
    },
    hold(token, on) {
      if (holders.has(token) === on) return;
      if (on) holders.add(token);
      else holders.delete(token);
      // Wer losgelassen hat, gibt den Turntable wieder frei: Die aktive Szene muss aufwachen.
      wakeAll();
    },
    publish(token, next) {
      look = next;
      version += 1;
      wakeAll(token);
    },
    reset() {
      members.get(activeToken() ?? "")?.reset?.();
    },
  };
}

/** Was eine Szene vom letzten Bild weiß: ihre Ansicht und die Veröffentlichung, bis zu der sie die gemeinsame Kamera kennt. */
export type CameraSeat = { look: Look | undefined; version: number };

export const newSeat = (): CameraSeat => ({ look: undefined, version: 0 });

/**
 * Der Abgleich einer Szene mit der gemeinsamen Kamera, einmal je Bild, mit der Ansicht `now`, die ihre Kamera gerade zeigt.
 * Die aktive Szene veröffentlicht ihre Bewegung an alle. Jede andere folgt: Hat jemand eine neue Ansicht veröffentlicht, oder
 * hat sich ihre Kamera von allein bewegt (die Steuerung läuft nach), ist die Rückgabe die Ansicht, auf die die Szene ihre
 * Kamera stellen soll; danach meldet sie mit `settle`, was ihre Steuerung daraus gemacht hat (sie hält Grenzen ein, die von
 * Modell zu Modell verschieden sind). Eine Szene, die erst später dazukommt, übernimmt die gemeinsame Ansicht gleich im
 * ersten Bild.
 */
export function syncCamera(
  link: CameraLink,
  token: string,
  seat: CameraSeat,
  now: Look,
): Look | undefined {
  if (seat.look !== undefined && link.isActive(token)) {
    if (!sameLook(now, seat.look)) {
      link.publish(token, now);
      seat.look = now;
      seat.version = link.version;
    }
    return undefined;
  }
  // Folgt: im ersten Bild (auch die aktive Szene, wenn davor schon jemand eine Ansicht veröffentlicht hat), bei einer neuen
  // Ansicht der aktiven Szene und wenn die eigene Steuerung von allein weitergelaufen ist.
  if (
    link.look !== undefined &&
    (seat.look === undefined || link.version !== seat.version || !sameLook(now, seat.look))
  ) {
    seat.version = link.version;
    return link.look;
  }
  seat.look ??= now;
  return undefined;
}

/** Die Szene hat die Kamera auf die übernommene Ansicht gestellt und meldet, was sie wirklich zeigt (kein Anlass zu veröffentlichen). */
export function settle(seat: CameraSeat, shown: Look) {
  seat.look = shown;
}

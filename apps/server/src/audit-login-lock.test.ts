// `login.locked` über mehrere Sperren und Tage (#206, ADR 0018): verdichtet je Benutzer und Tag. Eigene Datei, weil die
// Uhr hier vorgestellt wird und `newId` nie zurückläuft; die übrigen Fälle stehen in `audit-accounts.test.ts`.
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { testApp } from "./testing.ts";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

type Row = {
  action: string;
  auth: string;
  actor_id: string | null;
  target_type: string;
  target_id: string;
  target_ref: string;
  details: string;
  count: number;
  last_at: number | null;
  created_at: number;
  expires_at: number | null;
};

test("eine Zeile je Benutzer und Tag: weitere Sperren am selben Tag zählen hoch, abgewiesene Versuche nicht", async () => {
  const t = testApp();
  try {
    const lena = t.user("lena");
    const rows = () =>
      t.db.$client
        .prepare("SELECT * FROM audit_events WHERE action = 'login.locked' ORDER BY id")
        .all() as Row[];
    const attempts = async (times: number) => {
      const statuses: number[] = [];
      for (let i = 0; i < times; i++) {
        const res = await t.app.request("/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ handle: "lena", password: "falsch" }),
        });
        statuses.push(res.status);
      }
      return statuses;
    };

    // Tag 1, 08:00: zehn Fehlversuche sperren, der elfte und zwölfte werden abgewiesen.
    const day1 = new Date("2030-03-01T08:00:00.000Z").getTime();
    vi.setSystemTime(day1);
    expect(await attempts(12)).toEqual([...Array(10).fill(401), 429, 429]);
    expect(rows()).toHaveLength(1);
    const [first] = rows();
    expect(first).toMatchObject({
      auth: "system",
      actor_id: null,
      target_type: "user",
      target_id: lena.id,
      target_ref: "@lena",
      count: 1,
      last_at: null,
      created_at: day1,
      // Klasse Zugriff: Aufbewahrung 90 Tage.
      expires_at: day1 + 90 * DAY,
    });
    expect(JSON.parse(first?.details ?? "")).toEqual({
      lockedUntil: new Date(day1 + 15 * MINUTE).toISOString(),
    });

    // Noch gesperrt: kein neuer Eintrag, kein Zähler.
    vi.setSystemTime(day1 + 14 * MINUTE);
    expect(await attempts(1)).toEqual([429]);
    expect(rows().map((r) => r.count)).toEqual([1]);

    // Nach 15 Minuten neue Sperre am selben Tag: dieselbe Zeile, `count` 2, `last_at` gesetzt.
    const again = day1 + 15 * MINUTE + 1000;
    vi.setSystemTime(again);
    expect(await attempts(11)).toEqual([...Array(10).fill(401), 429]);
    expect(rows().map((r) => [r.count, r.last_at, r.created_at])).toEqual([[2, again, day1]]);

    // Am nächsten Tag eine neue Zeile.
    const day2 = day1 + DAY;
    vi.setSystemTime(day2);
    expect(await attempts(10)).toEqual(Array(10).fill(401));
    expect(rows().map((r) => [r.count, r.created_at])).toEqual([
      [2, day1],
      [1, day2],
    ]);
  } finally {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

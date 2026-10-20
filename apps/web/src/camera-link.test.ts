import { describe, expect, test, vi } from "vitest";
import { createCameraLink, newSeat, sameLook, settle, syncCamera } from "@/lib/camera-link";
import type { Look } from "@/lib/model-view";

const look = (x: number, y = 1, z = 3): Look => ({ position: [x, y, z], target: [0, 0, 0] });

describe("sameLook", () => {
  test("gleich ist, was bis auf Rundung gleich ist", () => {
    expect(sameLook(look(1), look(1))).toBe(true);
    expect(sameLook(look(1), look(1 + 1e-12))).toBe(true);
    expect(sameLook(look(1), look(1.001))).toBe(false);
    expect(sameLook(look(1), { position: [1, 1, 3], target: [0, 0.5, 0] })).toBe(false);
  });
});

describe("die Mitglieder der Kopplung", () => {
  test("die erste Szene ist aktiv (nur sie bewegt die Kamera, auch im Turntable); geht sie, ist es die nächste", () => {
    const link = createCameraLink();
    const leaveA = link.join("a", () => {});
    link.join("b", () => {});
    expect(link.isActive("a")).toBe(true);
    expect(link.isActive("b")).toBe(false);
    leaveA();
    leaveA(); // nochmal ist harmlos
    expect(link.isActive("b")).toBe(true);
    expect(link.isActive("a")).toBe(false);
  });

  test("wer die Kamera anfasst, wird aktiv; alle werden geweckt (die bisherige hört auf, die neue beginnt)", () => {
    const link = createCameraLink();
    const wakeA = vi.fn();
    const wakeB = vi.fn();
    link.join("a", wakeA);
    link.join("b", wakeB);
    link.activate("b");
    expect(link.isActive("b")).toBe(true);
    expect(link.isActive("a")).toBe(false);
    expect(wakeA).toHaveBeenCalled();
    expect(wakeB).toHaveBeenCalled();
    // Eine Szene, die nicht angemeldet ist, kann nicht aktiv werden.
    link.activate("ghost");
    expect(link.isActive("b")).toBe(true);
    expect(link.isActive("ghost")).toBe(false);
  });

  test("geht die aktive Szene, ist es wieder die erste; ihr Abgang weckt die nächste (sie muss den Turntable übernehmen)", () => {
    const link = createCameraLink();
    const wakeC = vi.fn();
    link.join("a", () => {});
    const leaveB = link.join("b", () => {});
    link.join("c", wakeC);
    link.activate("b");
    leaveB();
    expect(link.isActive("a")).toBe(true);
    expect(wakeC).toHaveBeenCalled();
  });

  test("solange eine Szene gehalten wird (Ziehen, Punkt setzen), ruht der Turntable aller; wer loslässt, weckt alle", () => {
    const link = createCameraLink();
    const wakeA = vi.fn();
    const wakeB = vi.fn();
    link.join("a", wakeA);
    link.join("b", wakeB);
    expect(link.held).toBe(false);
    link.hold("b", true);
    expect(link.held).toBe(true);
    link.hold("a", true);
    link.hold("b", false);
    expect(link.held).toBe(true); // a hält noch
    link.hold("a", false);
    expect(link.held).toBe(false);
    // Jede Änderung weckt die Szenen (die aktive dreht dann wieder).
    expect(wakeA.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(wakeB.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  test("zurücksetzen ruft die aktive Szene (die anderen folgen ihrer Kamera); ohne Szene tut es nichts", () => {
    const link = createCameraLink();
    link.reset();
    const resetA = vi.fn();
    const resetB = vi.fn();
    link.join("a", () => {}, resetA);
    link.join("b", () => {}, resetB);
    link.reset();
    expect(resetA).toHaveBeenCalledTimes(1);
    expect(resetB).not.toHaveBeenCalled();
    link.activate("b");
    link.reset();
    expect(resetB).toHaveBeenCalledTimes(1);
  });

  test("eine Szene, die geht, hält nichts mehr", () => {
    const link = createCameraLink();
    const leave = link.join("a", () => {});
    link.hold("a", true);
    leave();
    expect(link.held).toBe(false);
  });
});

describe("syncCamera: eine gemeinsame Kamera", () => {
  /** Zwei Szenen an einer Kopplung (`a` ist aktiv); `wakes` zählt, wen eine Veröffentlichung weckt. */
  function scenes() {
    const link = createCameraLink();
    const wakes = { a: 0, b: 0 };
    link.join("a", () => wakes.a++);
    link.join("b", () => wakes.b++);
    return { link, wakes, a: newSeat(), b: newSeat() };
  }

  test("das erste Bild merkt sich die Startansicht und veröffentlicht nichts", () => {
    const { link, a } = scenes();
    expect(syncCamera(link, "a", a, look(1))).toBeUndefined();
    expect(link.look).toBeUndefined();
    expect(link.version).toBe(0);
    expect(a.look).toEqual(look(1));
  });

  test("die aktive Szene veröffentlicht ihre Bewegung und weckt die anderen, nicht sich", () => {
    const { link, wakes, a, b } = scenes();
    syncCamera(link, "a", a, look(1));
    syncCamera(link, "b", b, look(1));
    expect(syncCamera(link, "a", a, look(2))).toBeUndefined();
    expect(link.look).toEqual(look(2));
    expect(link.version).toBe(1);
    expect(wakes).toEqual({ a: 0, b: 1 });
  });

  test("die anderen übernehmen die Ansicht einmal; danach bleibt es ruhig", () => {
    const { link, a, b } = scenes();
    syncCamera(link, "a", a, look(1));
    syncCamera(link, "b", b, look(1));
    syncCamera(link, "a", a, look(2));
    expect(syncCamera(link, "b", b, look(1))).toEqual(look(2));
    settle(b, look(2));
    expect(syncCamera(link, "b", b, look(2))).toBeUndefined();
    // Auch die aktive Szene bekommt nichts zurück.
    expect(syncCamera(link, "a", a, look(2))).toBeUndefined();
  });

  test("stellt die Steuerung die Ansicht anders (ihre Grenzen), gilt, was sie wirklich zeigt: Es gibt kein Hin und Her", () => {
    const { link, a, b } = scenes();
    syncCamera(link, "a", a, look(1));
    syncCamera(link, "b", b, look(1));
    syncCamera(link, "a", a, look(10));
    expect(syncCamera(link, "b", b, look(1))).toEqual(look(10));
    // B darf nicht so weit weg: Es zeigt 6 statt 10 und merkt sich das.
    settle(b, look(6));
    expect(syncCamera(link, "b", b, look(6))).toBeUndefined();
    expect(link.look).toEqual(look(10));
    expect(link.version).toBe(1);
  });

  test("eine Szene, die nicht aktiv ist, veröffentlicht nichts: Läuft ihre Steuerung nach (Dämpfung), wird sie auf die gemeinsame Ansicht zurückgestellt", () => {
    const { link, a, b } = scenes();
    syncCamera(link, "a", a, look(1));
    syncCamera(link, "b", b, look(1));
    syncCamera(link, "a", a, look(2));
    expect(syncCamera(link, "b", b, look(1))).toEqual(look(2));
    settle(b, look(2));
    // B treibt von allein weiter (Nachlauf), ohne dass jemand es anfasste.
    expect(syncCamera(link, "b", b, look(2.001))).toEqual(look(2));
    expect(link.look).toEqual(look(2));
    expect(link.version).toBe(1);
  });

  test("wer die Kamera anfasst, dessen Ansicht gilt, auch wenn die bisher aktive Szene noch nachläuft (Mausrad während des Turntables)", () => {
    const link = createCameraLink();
    const [a, b, c] = [newSeat(), newSeat(), newSeat()];
    for (const token of ["a", "b", "c"]) link.join(token, () => {});
    for (const [token, seat] of [
      ["a", a],
      ["b", b],
      ["c", c],
    ] as const) {
      syncCamera(link, token, seat, look(1));
    }
    // A (aktiv) dreht den Turntable: Jedes Bild eine neue Ansicht; B und C folgen.
    syncCamera(link, "a", a, look(2));
    for (const [token, seat] of [
      ["b", b],
      ["c", c],
    ] as const) {
      settle(seat, syncCamera(link, token, seat, look(1)) ?? look(1));
    }
    // Jemand zoomt in C: C wird aktiv, seine Ansicht ändert sich, und A dreht im selben Bild noch eine Stufe weiter.
    link.activate("c");
    expect(syncCamera(link, "a", a, look(2.001))).toEqual(look(2)); // A ist nicht mehr aktiv: zurückgestellt
    settle(a, look(2));
    expect(syncCamera(link, "c", c, look(1.5))).toBeUndefined(); // C veröffentlicht
    expect(link.look).toEqual(look(1.5));
    // Im nächsten Bild folgen A und B der Ansicht von C.
    expect(syncCamera(link, "a", a, look(2))).toEqual(look(1.5));
    expect(syncCamera(link, "b", b, look(2))).toEqual(look(1.5));
    expect(link.look).toEqual(look(1.5));
  });

  test("eine Szene, die später dazukommt, übernimmt die gemeinsame Ansicht gleich im ersten Bild", () => {
    const { link, a } = scenes();
    syncCamera(link, "a", a, look(1));
    syncCamera(link, "a", a, look(5));
    const late = newSeat();
    link.join("c", () => {});
    expect(syncCamera(link, "c", late, look(1))).toEqual(look(5));
  });

  test("auch die aktive Szene übernimmt im ersten Bild, was vor ihr veröffentlicht wurde (die Szenen davor sind schon weg)", () => {
    const link = createCameraLink();
    const leaveOld = link.join("old", () => {});
    const old = newSeat();
    syncCamera(link, "old", old, look(1));
    syncCamera(link, "old", old, look(5));
    leaveOld();
    // Die neue Szene ist nun die erste, also aktiv, kennt aber die Ansicht noch nicht.
    link.join("new", () => {});
    expect(syncCamera(link, "new", newSeat(), look(1))).toEqual(look(5));
  });

  test("Drehen, Zoomen und Verschieben sind alle eine Bewegung der Ansicht: Auch das Ziel wird gemeinsam", () => {
    const { link, a, b } = scenes();
    syncCamera(link, "a", a, look(1));
    syncCamera(link, "b", b, look(1));
    const panned: Look = { position: [1, 1, 3], target: [0.5, 0, 0] };
    syncCamera(link, "a", a, panned);
    expect(syncCamera(link, "b", b, look(1))).toEqual(panned);
  });
});

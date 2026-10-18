// Job-Queue in der Datenbank (F-80): kein zusätzlicher Dienst, Jobs überleben Neustarts.
import { and, asc, desc, eq, inArray, lte, or, sql } from "drizzle-orm";
import { newId } from "../index.ts";
import type { Conn } from "./index.ts";
import { jobs } from "./schema.ts";

export type Job = typeof jobs.$inferSelect;

export function enqueueJob(
  db: Conn,
  job: { type: string; ref?: string; payload: Record<string, unknown>; maxAttempts?: number },
): Job {
  return db
    .insert(jobs)
    .values({ id: newId(), ...job })
    .returning()
    .get();
}

/**
 * Nimmt den ältesten fälligen Job und sperrt ihn für `leaseMs`. Fällig ist ein wartender Job
 * nach `run_after` oder ein laufender, dessen Sperre abgelaufen ist (Worker hängt oder ist weg).
 */
export function claimJob(db: Conn, leaseMs: number, now = new Date()): Job | undefined {
  return db.transaction((tx) => {
    const due = tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        or(
          and(eq(jobs.status, "pending"), lte(jobs.runAfter, now)),
          and(eq(jobs.status, "running"), lte(jobs.lockedUntil, now)),
        ),
      )
      .orderBy(asc(jobs.runAfter))
      .limit(1)
      .get();
    if (!due) return undefined;
    return tx
      .update(jobs)
      .set({
        status: "running",
        attempts: sql`${jobs.attempts} + 1`,
        lockedUntil: new Date(now.getTime() + leaseMs),
      })
      .where(eq(jobs.id, due.id))
      .returning()
      .get();
  });
}

export function finishJob(db: Conn, id: string) {
  db.update(jobs)
    .set({ status: "done", lockedUntil: null, error: null })
    .where(eq(jobs.id, id))
    .run();
}

/** Fehlschlag: erneut nach `retryInMs`, oder endgültig `failed`, wenn die Versuche aufgebraucht sind. */
export function failJob(db: Conn, job: Job, error: string, retryInMs: number) {
  const final = job.attempts >= job.maxAttempts;
  db.update(jobs)
    .set({
      status: final ? "failed" : "pending",
      runAfter: new Date(Date.now() + retryInMs),
      lockedUntil: null,
      error,
    })
    .where(eq(jobs.id, job.id))
    .run();
}

/**
 * Beim Start: Jobs, die beim letzten Lauf mitten in der Arbeit waren, sofort wieder freigeben.
 * ponytail: nimmt an, dass genau ein Server-Prozess die Queue abarbeitet.
 */
export function releaseRunningJobs(db: Conn): number {
  return db
    .update(jobs)
    .set({ status: "pending", lockedUntil: null, runAfter: new Date() })
    .where(eq(jobs.status, "running"))
    .run().changes;
}

/** Jüngster Job je Typ für ein Objekt. */
export function latestJobs(db: Conn, ref: string, types: string[]): Job[] {
  const rows = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.ref, ref), inArray(jobs.type, types)))
    .orderBy(desc(jobs.id))
    .all();
  return types.flatMap((type) => rows.find((j) => j.type === type) ?? []);
}

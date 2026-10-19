// Job-Queue in der Datenbank (F-80): kein zusätzlicher Dienst, Jobs überleben Neustarts.
import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql } from "drizzle-orm";
import { type JobErrorCode, type Notice, newId } from "../index.ts";
import type { Conn } from "./index.ts";
import { jobs } from "./schema.ts";

export type Job = typeof jobs.$inferSelect;

/**
 * Die Jobs rund um Versionen (`ref` ist die Versions-ID); die Handler stehen in `jobs.ts`. Hier, damit auch Abfragen der
 * Datenbank (z. B. ob die Vorschau eines Sets noch entsteht) die Typen kennen.
 */
export const JOB_TYPES = { metadata: "metadata.extract", thumbnail: "thumbnail.image" } as const;

/**
 * Warum ein Versuch scheiterte: Code mit Parametern für die Anzeige (ADR 0011) und die technische Meldung für Logs.
 * `final`: nicht wiederholen, weil ein neuer Versuch nichts ändert (Zeitlimit, Datei zu groß).
 */
export type JobFailure = Notice<JobErrorCode> & { message: string; final?: boolean };

/**
 * Fehler eines Jobs mit Code für die Anzeige (ADR 0011). `final`: nicht wiederholen, weil ein neuer Versuch nichts
 * ändert. Jeder andere Fehler gilt als `job_failed` mit seiner Meldung als `detail` und wird wiederholt.
 */
export class JobError extends Error {
  readonly code: JobErrorCode;
  readonly params?: Notice["params"];
  readonly final: boolean;

  constructor(
    code: JobErrorCode,
    message: string,
    options: { params?: Notice["params"]; final?: boolean } = {},
  ) {
    super(message);
    this.name = "JobError";
    this.code = code;
    this.params = options.params;
    this.final = options.final ?? false;
  }
}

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

/** Fehler eines Jobs, der mitten in der Arbeit verloren ging und keinen Versuch mehr hat; ohne Parameter. */
const INTERRUPTED = {
  status: "failed",
  lockedUntil: null,
  error:
    "Worker während des Jobs weg (Neustart, Absturz oder hängende Sperre), keine Versuche mehr",
  errorCode: "job_interrupted" satisfies JobErrorCode,
  errorParams: null,
} as const;

/**
 * Nimmt den ältesten fälligen Job und sperrt ihn für `leaseMs`. Fällig ist ein wartender Job nach `run_after` oder ein
 * laufender, dessen Sperre abgelaufen ist (Worker hängt oder ist weg). Hat ein solcher seine Versuche schon
 * aufgebraucht, gilt er als gescheitert statt noch einmal zu laufen: Ein Job, der den Worker zum Absturz bringt, soll ihn
 * nicht endlos wieder abstürzen lassen.
 */
export function claimJob(db: Conn, leaseMs: number, now = new Date()): Job | undefined {
  return db.transaction((tx) => {
    const lost = and(eq(jobs.status, "running"), lte(jobs.lockedUntil, now));
    const exhausted = and(lost, gte(jobs.attempts, jobs.maxAttempts));
    // Erst nachsehen, dann schreiben: Ein Durchlauf ohne Arbeit (jede Sekunde, solange nichts ansteht) bleibt ein Lesen.
    if (tx.select({ id: jobs.id }).from(jobs).where(exhausted).limit(1).get()) {
      tx.update(jobs).set(INTERRUPTED).where(exhausted).run();
    }
    const due = tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        or(
          and(eq(jobs.status, "pending"), lte(jobs.runAfter, now)),
          and(lost, lt(jobs.attempts, jobs.maxAttempts)),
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
    .set({ status: "done", lockedUntil: null, error: null, errorCode: null, errorParams: null })
    .where(eq(jobs.id, id))
    .run();
}

/**
 * Fehlschlag: erneut nach `retryInMs`, oder endgültig `failed`, wenn die Versuche aufgebraucht sind oder ein neuer
 * Versuch nichts ändert (`failure.final`).
 */
export function failJob(db: Conn, job: Job, failure: JobFailure, retryInMs: number) {
  const final = failure.final || job.attempts >= job.maxAttempts;
  db.update(jobs)
    .set({
      status: final ? "failed" : "pending",
      runAfter: new Date(Date.now() + retryInMs),
      lockedUntil: null,
      error: failure.message,
      errorCode: failure.code,
      errorParams: failure.params ?? null,
    })
    .where(eq(jobs.id, job.id))
    .run();
}

/**
 * Beim Start: Jobs, die beim letzten Lauf mitten in der Arbeit waren, sofort wieder freigeben; hatten sie schon alle
 * Versuche, sind sie gescheitert (wie bei einer abgelaufenen Sperre in `claimJob`).
 * ponytail: nimmt an, dass genau ein Server-Prozess die Queue abarbeitet.
 */
export function releaseRunningJobs(db: Conn): number {
  return db.transaction((tx) => {
    const running = eq(jobs.status, "running");
    tx.update(jobs)
      .set(INTERRUPTED)
      .where(and(running, gte(jobs.attempts, jobs.maxAttempts)))
      .run();
    return tx
      .update(jobs)
      .set({ status: "pending", lockedUntil: null, runAfter: new Date() })
      .where(running)
      .run().changes;
  });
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

// Job queue in the database (F-80): no extra service, jobs survive restarts.
import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql } from "drizzle-orm";
import { type JobErrorCode, type Notice, newId } from "../index.ts";
import type { Conn } from "./index.ts";
import { jobs } from "./schema.ts";

export type Job = typeof jobs.$inferSelect;

/**
 * The jobs around versions (`ref` is the version ID); the handlers are in `jobs.ts`. Here so that database queries too
 * (e.g. whether a set's preview is still being generated) know the types.
 */
export const JOB_TYPES = { metadata: "metadata.extract", thumbnail: "thumbnail.image" } as const;

/**
 * Why an attempt failed: code with parameters for display (ADR 0011) and the technical message for logs. `final`: do
 * not retry, because a new attempt changes nothing (time limit, file too large).
 */
export type JobFailure = Notice<JobErrorCode> & { message: string; final?: boolean };

/**
 * Error of a job with a code for display (ADR 0011). `final`: do not retry, because a new attempt changes nothing. Any
 * other error counts as `job_failed` with its message as `detail` and is retried.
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

/** Error of a job that was lost in the middle of its work and has no attempts left; without parameters. */
const INTERRUPTED = {
  status: "failed",
  lockedUntil: null,
  error: "Worker gone during the job (restart, crash or stuck lease), no attempts left",
  errorCode: "job_interrupted" satisfies JobErrorCode,
  errorParams: null,
} as const;

/**
 * A job that was lost in the middle of its work (the process died or hung, the lease expired) is tried at most this
 * often, even with more `maxAttempts`: a file that crashes the server would otherwise crash it 5 times (#11). Ordinary
 * errors still get all of `maxAttempts`.
 */
export const MAX_INTERRUPTED_ATTEMPTS = 2;
const interruptedLimit = sql`min(${jobs.maxAttempts}, ${MAX_INTERRUPTED_ATTEMPTS})`;

/**
 * Takes the oldest due job and locks it for `leaseMs`. A waiting job is due after `run_after`, a running one when its
 * lease has expired (worker hangs or is gone). If such a job has used up its attempts (`MAX_INTERRUPTED_ATTEMPTS` at most),
 * it counts as failed instead of running again: a job that crashes the worker should not keep crashing it.
 */
export function claimJob(db: Conn, leaseMs: number, now = new Date()): Job | undefined {
  return db.transaction((tx) => {
    const lost = and(eq(jobs.status, "running"), lte(jobs.lockedUntil, now));
    const exhausted = and(lost, gte(jobs.attempts, interruptedLimit));
    // Look first, then write: a run without work (every second while nothing is pending) stays a read.
    if (tx.select({ id: jobs.id }).from(jobs).where(exhausted).limit(1).get()) {
      tx.update(jobs).set(INTERRUPTED).where(exhausted).run();
    }
    const due = tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        or(
          and(eq(jobs.status, "pending"), lte(jobs.runAfter, now)),
          and(lost, lt(jobs.attempts, interruptedLimit)),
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
 * Failure: again after `retryInMs`, or `failed` for good when the attempts are used up or a new attempt changes nothing
 * (`failure.final`).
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
 * On start: release jobs that were in the middle of their work during the last run right away; if they already had all
 * their attempts (`MAX_INTERRUPTED_ATTEMPTS` at most), they have failed (as with an expired lease in `claimJob`).
 * ponytail: assumes exactly one server process works the queue.
 */
export function releaseRunningJobs(db: Conn): number {
  return db.transaction((tx) => {
    const running = eq(jobs.status, "running");
    tx.update(jobs)
      .set(INTERRUPTED)
      .where(and(running, gte(jobs.attempts, interruptedLimit)))
      .run();
    return tx
      .update(jobs)
      .set({ status: "pending", lockedUntil: null, runAfter: new Date() })
      .where(running)
      .run().changes;
  });
}

/** Latest job per type for an object. */
export function latestJobs(db: Conn, ref: string, types: string[]): Job[] {
  const rows = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.ref, ref), inArray(jobs.type, types)))
    .orderBy(desc(jobs.id))
    .all();
  return types.flatMap((type) => rows.find((j) => j.type === type) ?? []);
}

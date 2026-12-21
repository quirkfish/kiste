// Argon2id (19 MiB, 2 passes) runs on libuv's thread pool (4 threads by default), which every file access shares:
// static files, downloads, uploads, sharp. Without a cap, a flood of anonymous logins queues so many checks that a
// legitimate login and any `fs.stat` wait for seconds (issue #13, ADR 0017). So at most `PASSWORD_WORK_CONCURRENCY`
// hashes or checks run at a time, a few more wait, and anything beyond that is refused at once.
import { hash, verify } from "@node-rs/argon2";

/** Argon2 runs at once at most; the other threads of the pool stay free for file I/O. */
export const PASSWORD_WORK_CONCURRENCY = 2;
/** Waiting at most; with ~50–200 ms per check that is a wait of about a second. Beyond it: `PasswordBusyError`. */
export const PASSWORD_WORK_QUEUE = 16;
/** Seconds a refused client should wait (`Retry-After`). */
export const PASSWORD_BUSY_RETRY_SECONDS = 2;

/** Too many password checks at once; the server answers 429 with `Retry-After` (`app.ts`). */
export class PasswordBusyError extends Error {
  constructor() {
    super("Too many sign-ins at the moment; try again in a few seconds");
    this.name = "PasswordBusyError";
  }
}

let running = 0;
const waiting: (() => void)[] = [];

/** Whether a new hash or check would get a slot or a place in the queue (checked by the login lock before counting). */
export const passwordWorkAvailable = () =>
  running < PASSWORD_WORK_CONCURRENCY || waiting.length < PASSWORD_WORK_QUEUE;

/** Runs `work` in a slot; throws `PasswordBusyError` synchronously, before any work, if the queue is full. */
function inSlot<T>(work: () => Promise<T>): Promise<T> {
  if (!passwordWorkAvailable()) throw new PasswordBusyError();
  const slot =
    running < PASSWORD_WORK_CONCURRENCY
      ? Promise.resolve()
      : new Promise<void>((resolve) => waiting.push(resolve));
  if (running < PASSWORD_WORK_CONCURRENCY) running++;
  return slot.then(work).finally(() => {
    // Hand the slot straight to the next one waiting (`running` stays), otherwise free it.
    const next = waiting.shift();
    if (next) next();
    else running--;
  });
}

/** Argon2id hash of `password`, in a slot. */
export const hashPassword = (password: string) => inSlot(() => hash(password));

/**
 * Whether `password` matches `passwordHash`, in a slot. The hash may still be on its way (the dummy hash for unknown
 * handles): the slot is taken, or refused, at the call, never after an await.
 */
export const verifyPasswordHash = (passwordHash: string | Promise<string>, password: string) =>
  inSlot(async () => verify(await passwordHash, password));

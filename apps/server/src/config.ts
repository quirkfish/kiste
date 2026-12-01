import { resolve } from "node:path";
import { z } from "zod";

/** Maximum size of a file uploaded through a presigned upload URL when KISTE_MAX_UPLOAD_BYTES is not set (4 GiB). */
export const DEFAULT_MAX_UPLOAD_BYTES = 4 * 1024 ** 3;

/** Maximum retention in days (about 100 years); more is a typo, 0 means unlimited. */
export const MAX_RETENTION_DAYS = 36_500;

const retentionDays = (fallback: number) =>
  z.coerce.number().int().min(0).max(MAX_RETENTION_DAYS).default(fallback);

const envSchema = z.object({
  KISTE_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  KISTE_DATA_DIR: z.string().min(1).default("./data"),
  KISTE_LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  KISTE_PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  KISTE_ADMIN_TOKEN: z.string().min(16, "at least 16 characters").optional(),
  KISTE_JOB_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  KISTE_MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_MAX_UPLOAD_BYTES),
  // Retention of the audit log in days, 0 means unlimited (ADR 0018); applies to new rows only.
  KISTE_AUDIT_RETENTION_DAYS: retentionDays(0),
  KISTE_AUDIT_ACCESS_RETENTION_DAYS: retentionDays(90),
  // Days in the trash before final deletion; 0 means never (ADR 0024).
  KISTE_TRASH_DAYS: retentionDays(30),
});

export type Config = ReturnType<typeof loadConfig>;

/** Reads the configuration from environment variables; throws on invalid values. */
export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  const e = result.data;
  return {
    port: e.KISTE_PORT,
    dataDir: resolve(e.KISTE_DATA_DIR),
    logLevel: e.KISTE_LOG_LEVEL,
    publicUrl: e.KISTE_PUBLIC_URL ?? `http://localhost:${e.KISTE_PORT}`,
    adminToken: e.KISTE_ADMIN_TOKEN,
    jobConcurrency: e.KISTE_JOB_CONCURRENCY,
    maxUploadBytes: e.KISTE_MAX_UPLOAD_BYTES,
    auditRetention: {
      eventsDays: e.KISTE_AUDIT_RETENTION_DAYS,
      accessDays: e.KISTE_AUDIT_ACCESS_RETENTION_DAYS,
    },
    trashDays: e.KISTE_TRASH_DAYS,
  };
}

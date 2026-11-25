import { resolve } from "node:path";
import { z } from "zod";

/** Höchstgröße einer Datei über eine vorsignierte Upload-URL, wenn KISTE_MAX_UPLOAD_BYTES fehlt (4 GiB). */
export const DEFAULT_MAX_UPLOAD_BYTES = 4 * 1024 ** 3;

/** Höchste Aufbewahrung in Tagen (rund 100 Jahre); mehr ist ein Tippfehler, für unbegrenzt gibt es 0. */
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
  KISTE_ADMIN_TOKEN: z.string().min(16, "mindestens 16 Zeichen").optional(),
  KISTE_JOB_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  KISTE_MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_MAX_UPLOAD_BYTES),
  // Aufbewahrung im Audit-Log in Tagen, 0 heißt unbegrenzt (ADR 0018); wirkt nur auf neue Zeilen.
  KISTE_AUDIT_RETENTION_DAYS: retentionDays(0),
  KISTE_AUDIT_ACCESS_RETENTION_DAYS: retentionDays(90),
  // Frist im Papierkorb in Tagen, danach endgültig gelöscht; 0 heißt nie (ADR 0024).
  KISTE_TRASH_DAYS: retentionDays(30),
});

export type Config = ReturnType<typeof loadConfig>;

/** Liest die Konfiguration aus Umgebungsvariablen; wirft bei ungültigen Werten. */
export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Ungültige Konfiguration:\n${z.prettifyError(result.error)}`);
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

// `PUT /projects/{project}/usage` für `kiste sync` und `kiste init --name` (ADR 0026).

import type { KisteClient } from "@kiste/api";
import { type Connection, call, describeFailure } from "./connection.ts";

export type UsageEntry = { asset: string; version: number; path: string; modified: boolean };
export type UsageResult = {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  syncedAt: string;
};

/**
 * Meldet die Liste des Verbrauchers an ein Projekt. Antwortet der Server mit 404 oder 403, erreicht das Token das
 * Projekt nicht: `undefined` (übersprungen). Jeder andere Fehler wird geworfen.
 */
export async function reportUsage(
  connection: Connection,
  client: KisteClient,
  project: string,
  consumer: string,
  entries: UsageEntry[],
): Promise<UsageResult | undefined> {
  const request = client.api.PUT("/projects/{project}/usage", {
    params: { path: { project } },
    body: { consumer, entries },
  });
  let result: Awaited<typeof request>;
  try {
    result = await request;
  } catch (err) {
    throw describeFailure(connection.server, err);
  }
  if (result.response.status === 404 || result.response.status === 403) return undefined;
  return call(connection.server, Promise.resolve(result));
}

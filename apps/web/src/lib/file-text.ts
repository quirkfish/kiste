// Loads the beginning of a text file for the text viewer: at most `TEXT_LIMIT` bytes, even for very large files.
import { KisteApiError } from "@quirkfish/kiste-api";
import { queryOptions } from "@tanstack/react-query";
import type { AssetSource, SourceFile } from "@/lib/asset-source";
import { TEXT_LIMIT } from "@/lib/text-source";

export type FileText = {
  text: string;
  /** The file is larger than what was loaded; its end is missing. */
  truncated: boolean;
};

/**
 * Bytes as UTF-8. If the file is truncated, the rest of a character split at the boundary is missing: it should not
 * appear as "�" at the end, but not at all.
 */
export const decodeText = (bytes: Uint8Array, truncated: boolean) =>
  new TextDecoder("utf-8").decode(bytes, { stream: truncated });

/** Does the text look like a binary file? No text contains a NUL byte (UTF-16 does). */
export const looksBinary = (text: string) => text.includes("\0");

/** Reads at most `limit` bytes and aborts the rest of the transfer. */
async function readUpTo(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, limit);
  const bytes = new Uint8Array(limit);
  let length = 0;
  while (length < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value.subarray(0, limit - length);
    bytes.set(chunk, length);
    length += chunk.length;
  }
  // If a server ignores the Range header, the transfer of the whole file stops here too.
  await reader.cancel();
  return bytes.subarray(0, length);
}

/**
 * Fetches the beginning of the file at `url`. `size` is the size according to the version's file info: if it is larger
 * than `TEXT_LIMIT`, only the beginning goes over the wire via a range request, otherwise the whole file.
 */
export async function fetchFileText(
  url: string,
  size: number,
  signal?: AbortSignal,
): Promise<FileText> {
  const truncated = size > TEXT_LIMIT;
  const response = await fetch(url, {
    signal,
    headers: truncated ? { Range: `bytes=0-${TEXT_LIMIT - 1}` } : undefined,
  });
  if (!response.ok) {
    throw new KisteApiError(response.status, await response.json().catch(() => undefined));
  }
  return { text: decodeText(await readUpTo(response, TEXT_LIMIT), truncated), truncated };
}

/**
 * Beginning of a text file for the text viewer, loaded through `source`. A file's content never changes; the key comes
 * from the source (`fileKey`; the hash for the session source): no refetch after asset changes, and the same file in two
 * versions comes from the cache. That is also why it is not under `ASSETS_KEY`. Here rather than in `api.ts` so the
 * main bundle does not load any of it.
 */
export const fileTextQuery = (source: AssetSource, file: SourceFile) =>
  queryOptions({
    queryKey: source.fileKey(file),
    queryFn: ({ signal }) => fetchFileText(source.fileUrl(file.path), file.size, signal),
    staleTime: Number.POSITIVE_INFINITY,
  });

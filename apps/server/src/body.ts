// Reading a request body into memory with a size limit and a deadline: the JSON body of the API (`app.ts`) and of the
// MCP endpoint (`mcp.ts`). Files never come through here; they are streamed by their own routes.

/** How long a client may take to send a JSON body (at most 2 MB); after that 408. */
export const BODY_TIMEOUT_MS = 60_000;

export type BodyResult =
  | { state: "ok"; bytes: Uint8Array<ArrayBuffer> }
  | { state: "too_large" }
  | { state: "timeout" };

/**
 * Reads the whole body of `request`, whatever its `Content-Type`: a `Content-Length` above `maxBytes` is refused before
 * anything is read, a body without one (chunked) is counted while reading and cut off at the first byte too many.
 * A body that takes longer than `timeoutMs` is cancelled, so a stalled client does not hold a request open until
 * Node's `requestTimeout` (5 minutes).
 */
export async function readBody(
  request: Request,
  maxBytes: number,
  timeoutMs = BODY_TIMEOUT_MS,
): Promise<BodyResult> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return { state: "too_large" };
  const stream = request.body;
  if (!stream) return { state: "ok", bytes: new Uint8Array(0) };

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    for (;;) {
      const read = await Promise.race([reader.read(), deadline]);
      if (read === "timeout") {
        void reader.cancel().catch(() => {});
        return { state: "timeout" };
      }
      if (read.done) break;
      size += read.value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        return { state: "too_large" };
      }
      chunks.push(read.value);
    }
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { state: "ok", bytes };
}

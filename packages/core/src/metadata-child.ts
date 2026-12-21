// Entry of a parser process (`runParser` in `metadata.ts`, #11): takes one request at a time over IPC, calls that
// export of the parser module and sends back the result or the error message. The module comes from the server's own
// code (a test passes its own), never from a request.
process.on("message", async (message: { module: string; name: string; args: unknown[] }) => {
  let reply: { result?: unknown; error?: string };
  try {
    const parsers = (await import(message.module)) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const parse = parsers[message.name];
    if (typeof parse !== "function")
      throw new Error(`Parser module has no function "${message.name}"`);
    // The advanced serialization turns a Buffer into a plain Uint8Array; the parsers expect Buffers.
    const args = message.args.map((arg) =>
      arg instanceof Uint8Array ? Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength) : arg,
    );
    reply = { result: await parse(...args) };
  } catch (err) {
    reply = { error: err instanceof Error ? err.message : String(err) };
  }
  process.send?.(reply);
});
// The server is gone (restart, crash): nobody waits for a result.
process.once("disconnect", () => process.exit(0));

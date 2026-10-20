import { defineProject } from "vitest/config";

// Der NAS-Runner hängt zeitweise mehrere Sekunden, Hooks liefen schon in Vitests 10 s (`afterAll` in `mcp.test.ts`).
// `--hookTimeout` auf der Kommandozeile greift in Projekten nicht (Vitest 5), daher hier; lokal bleibt es bei 10 s.
export default defineProject({ test: { hookTimeout: process.env.CI ? 60_000 : undefined } });

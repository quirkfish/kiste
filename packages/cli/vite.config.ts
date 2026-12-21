import { defineConfig } from "vite";
import { licenseNotices } from "../../scripts/license-notices.ts";
import pkg from "./package.json" with { type: "json" };

/**
 * The header of the bundle: users download the single file from a server (ADR 0010), so the license notice has to
 * travel inside it (AGPL-3.0 section 4/5, ADR 0030). The third-party notices are appended at its end.
 */
export const BANNER = `#!/usr/bin/env node
/*!
 * Kiste CLI ${pkg.version} - https://github.com/quirkfish/kiste
 * Copyright (c) 2026 Rainer Wiegand / Quirkfish
 * SPDX-License-Identifier: ${pkg.license}
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General
 * Public License version 3 (https://www.gnu.org/licenses/agpl-3.0.html). It comes WITHOUT ANY WARRANTY. Its source code
 * is at the address above. Licenses of the third-party code in this file: see the comment at its end.
 */`;

// Builds the CLI as a single file `dist/kiste.mjs` (ADR 0010): SSR build with all dependencies, without chunk splitting.
export default defineConfig({
  plugins: [licenseNotices()],
  define: { __KISTE_CLI_VERSION__: JSON.stringify(pkg.version) },
  build: {
    ssr: "src/index.ts",
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        entryFileNames: "kiste.mjs",
        banner: BANNER,
        codeSplitting: false,
      },
    },
  },
  ssr: { noExternal: true },
});

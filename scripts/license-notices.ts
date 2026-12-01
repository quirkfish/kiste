import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

/**
 * Collects the license texts of every third-party package that ends up in a bundle. MIT, BSD, Apache and OFL require the
 * notice to travel with copies, and minifying drops the license comments. `file` writes them as a separate asset (web
 * app: served as `/third-party-licenses.txt`); without it they are appended to the single chunk as a comment (CLI).
 * `extra` names packages that reach the bundle without a JavaScript module, such as fonts pulled in by CSS `@import`.
 */
export function licenseNotices({
  file,
  extra = [],
}: {
  file?: string;
  extra?: string[];
} = {}): Plugin {
  let root = process.cwd();
  return {
    name: "kiste-license-notices",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_options, bundle) {
      const require = createRequire(join(root, "package.json"));
      const dirs = new Set(extra.map((name) => dirname(require.resolve(`${name}/package.json`))));
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of Object.keys(output.modules)) {
          const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id.replaceAll("\\", "/"));
          if (match?.[1]) dirs.add(match[1]);
        }
      }
      const text = [...dirs]
        .map(notice)
        .sort((a, b) => a.localeCompare(b))
        .join(`\n${"-".repeat(80)}\n\n`);
      if (file) {
        this.emitFile({ type: "asset", fileName: file, source: text });
        return;
      }
      const chunks = Object.values(bundle).filter((output) => output.type === "chunk");
      const [chunk] = chunks;
      if (chunks.length !== 1 || !chunk || chunk.type !== "chunk") {
        this.error("license notices: expected exactly one chunk to append to");
      }
      chunk.code += `\n/*\nThird-party licenses\n\n${text.replaceAll("*/", "* /")}\n*/\n`;
    },
  };
}

function notice(dir: string): string {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    name: string;
    version: string;
    license?: string;
  };
  const files = readdirSync(dir).filter((name) => /^(licen[cs]e|copying|notice)/i.test(name));
  const texts = files.map((name) => readFileSync(join(dir, name), "utf8").trim());
  const license = pkg.license ?? "unknown";
  const body =
    texts.length > 0 ? texts.join("\n\n") : `License: ${license} (no license file in the package)`;
  return `${pkg.name} ${pkg.version} (${license})\n\n${body}\n`;
}

# ADR 0005: Text viewer with Shiki and react-markdown

- Status: accepted
- Date: 2026-10-19

## Context

F-32 requires showing text, Markdown, JSON, YAML and Godot resources (`.tscn`, `.tres`) with syntax highlighting. The files come from agents and users and are not trusted: Markdown must never run as HTML or load anything by itself (N-4), and the UI must not depend on services outside its own server (N-5, no CDN). Files can be of any size; a 50 MB text must not freeze the browser.

## Decision

- **Highlighting: Shiki** (MIT) in its fine-grained core (`shiki/core`) with the **JavaScript regex engine**, not the WebAssembly engine. Each grammar is its own dynamic import and so its own chunk. The build contains only `markdown`, `json`, `yaml`, `gdresource` (pulls in `gdscript` and `gdshader`), `gdscript`, `xml` (pulls in `java`) and `csv`, not the roughly 250 languages of the package. `gdresource` understands Godot's `.tscn` and `.tres`. The themes `github-light` and `github-dark` color every token with CSS variables; the page's color scheme picks one without re-highlighting.
- **Language of a file:** the extension decides; the MIME type is only a hint, because the server often holds just `application/octet-stream` or `text/plain` for `.tscn`, `.gd` or `.yaml`.
- **Markdown: `react-markdown` with `remark-gfm`** (both MIT), without `rehype-raw`. GFM is included because agents write tables and task lists. The viewer can switch to the source.
- **Safety rules for user Markdown:**
  - Raw HTML (`<script>`, `<img onerror>`, `<iframe>`) appears as text. Only React builds elements, from the syntax tree; there is no `innerHTML`.
  - Links only with `http:`, `https:` or `mailto:` (checked via `new URL(…).protocol`, so disguised schemes like `java\tscript:` fail). Everything else, including relative addresses, stays text. Web links open with `rel="noopener noreferrer nofollow"` and no referrer.
  - Images are never rendered as `<img>`, not even relative ones: the alt text appears, as a link for web addresses. So there are no tracking pixels in user Markdown.
  - The content of every other text file is placed in the document only as text.
- **Limits** (measured in Chromium, also with 4× CPU throttling: longest long task about 100 ms):

  | Limit | Value | Reason |
  |---|---|---|
  | Loaded head of the file | 1 MiB via range request | Size from the file info; the rest is left to the download, with a notice |
  | Lines in the document | 30,000 | Each line is an element; a million line breaks or an indented number array would stall the page |
  | Highlighted text | 256 KB | Each token is an element: 512 KB of source yields 100,000 to 200,000 |
  | Rendered Markdown | 128 KB | react-markdown runs in one go and costs a little over 3 ms per KB (1 MB: 7 s); above that the source is shown |
  | Highlighted line | under 1,000 characters | Cost grows faster than linearly; for YAML 3.5 ms for 1,000, 13 ms for 2,000 and 78 ms for 5,000 characters. Longer lines stay uncolored |
  | Tokenizing | slices of at most 8 ms (target), within them batches of at most 50 lines and 2,000 characters, at most 4 s in total | The UI gets a turn between slices; a batch is never larger than a few lines |

- **Single-line JSON** is indented by rewrapping the text, not by re-serializing the value: numbers like `12345678901234567890` (seeds), key order, duplicate keys and escapes stay as they are, which `JSON.parse` plus `JSON.stringify` would change. Invalid or truncated JSON is left unchanged.
- **Licenses:** All bundled grammars, including the pulled-in ones, are MIT: `csv` (mechatroner), `gdresource`, `gdscript` and `gdshader` (godot-vscode-plugin), `java`, `json`, `markdown` and `xml` (microsoft/vscode), `yaml` from `textmate/yaml.tmbundle` (its `Syntaxes/YAML-license.txt` is the MIT license, Copyright (c) 2015 FichteFoll). The themes `github-light` and `github-dark` (primer) are MIT too.

Reasons:

- **Shiki** uses the same TextMate grammars as VS Code and knows Godot resources, which the usual libraries lack. Light and dark in one pass, modular, no runtime access to third parties.
- **JavaScript engine instead of Oniguruma/WASM:** saves about 450 KB of WebAssembly and needs no CSP exception (`wasm-unsafe-eval`, see [ADR 0007](0007-csp-of-the-app-shell.md)). All seven grammars work correctly with it.
- **react-markdown:** the syntax tree becomes React elements directly; no HTML string is ever produced that a sanitizer would have to clean. The safe state is the default; raw HTML would need an extra plugin.
- **Time slicing instead of a web worker:** batch and time budgets keep the longest long task at about 100 ms in the measurements (4× CPU throttling) and need no second bundle and message channel.

## Rejected

- highlight.js and Prism: as far as we know, no grammar for `.tscn`/`.tres` in their standard sets.
- The full Shiki bundle (`shiki`, `shiki/bundle/full`): every language in the build.
- `marked` or `markdown-it` with DOMPurify: produces HTML whose safety depends on sanitizing; no HTML is needed here.
- CodeMirror: an editor framework, and editing in the browser is out of scope.
- A virtualized list for large texts: with switchable line wrapping, lines have no fixed height; the limits above are simpler.

## Consequences

- The safety of user Markdown rests on the rendering rules above (no HTML, no `<img>`, link allowlist). The app shell's Content Security Policy ([ADR 0007](0007-csp-of-the-app-shell.md)) is a second line of defense.
- Rendered Markdown shows raw HTML (`<br>`, `<details>`) as text; the source toggle is the way out. Images, even relative ones pointing to files of the same version, do not appear.
- Large files are only partly visible (first 1 MiB, at most 30,000 lines) and uncolored above 256 KB; a truncated, minified JSON appears as one line.
- A new language needs an entry in `GRAMMARS` (`lib/highlight.ts`) and in `BY_EXTENSION` (`lib/text-source.ts`). It costs nothing until a file of that language is opened.
- The main bundle only grows by the viewer selection (+1.2 KB). A Godot scene loads about 200 KB (65 KB gzip) once, rendered Markdown about 138 KB (41 KB gzip).
- The limits were measured in Chromium. On slow devices the time budget (8 ms per slice) applies, and the character and line limits keep even a single batch small.

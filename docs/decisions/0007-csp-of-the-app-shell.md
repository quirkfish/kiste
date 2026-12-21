# ADR 0007: Content Security Policy and security headers of the app shell

- Status: accepted
- Date: 2026-10-19

## Context

N-4 requires a Content Security Policy. File responses (`download.ts`) carry their own strict one (`sandbox; default-src 'none'`); the app shell, that is `index.html` and everything under `/assets/`, needs one too. The UI runs on the same origin as the API and the session cookie: if script were injected (through a dependency, or a bug when rendering user content), it would have all the rights of the signed-in person. A strict CSP is the second line of defense behind safe rendering ([ADR 0005](0005-text-viewer.md)), and it enforces N-5 in the browser: whatever does not come from the own server is never requested.

The UI needs nothing from third parties for this: no inline script (`public/theme.js` is deliberately an external file), fonts from `@fontsource-variable/*` packages inside the build, Shiki with the JavaScript regex engine (no WebAssembly), and React sets `style` props through the CSSOM, which CSP does not affect.

## Decision

- **Where:** `createApp` (`apps/server/src/app.ts`) sets the headers on every response of the app shell and the static files, that is `index.html`, the SPA fallback, `/assets/…` and `theme.js`, in the same middleware that sets `Cache-Control`. **API responses stay unchanged**, as do file responses (`/api/v1/blobs/…`, `…/files/…`): they keep their own stricter CSP from `download.ts`.
- **The Vite dev server is not affected** (`pnpm dev`): it needs inline scripts for hot reload. The CSP applies only to the built server, which is what the E2E suite runs against.
- **Further headers:** `X-Content-Type-Options: nosniff` (a script MIME type is never guessed) and `Referrer-Policy: same-origin` (project and asset addresses never go to third parties, not even through a link in user Markdown). `X-Frame-Options` is not needed next to `frame-ancestors 'none'`.
- **The policy** (`APP_SHELL_CSP`):

  ```
  default-src 'self'; script-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline';
  img-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none';
  frame-ancestors 'none'; base-uri 'none'; form-action 'self'
  ```

  | Directive | Value | Reason |
  |---|---|---|
  | `default-src` | `'self'` | Fallback for everything not listed (fonts, media, manifest): own server only. Fonts come from `/assets/`. |
  | `script-src` | `'self'` | Only bundled scripts from the own server: no inline script, no `eval`, no `wasm-unsafe-eval`. |
  | `style-src` | `'self'` | Stylesheets only from the own server; `style="…"` attributes in HTML stay blocked (no `style-src-attr`). |
  | `style-src-elem` | `'self' 'unsafe-inline'` | **Relaxation 1**, see below. |
  | `img-src` | `'self' data: blob:` | Previews and originals come from the own server. `data:` and `blob:` for textures that the glTF loader loads as `<img>` in browsers without the ImageBitmap path (Safari before 17, Firefox before 98); Chromium uses `connect-src`. Not covered by the E2E suite (Chromium only). |
  | `connect-src` | `'self' data: blob:` | `fetch`/XHR only to the own server (API, tus uploads). **Relaxation 2** for `data:` and `blob:`, see below. |
  | `worker-src` | `'self' blob:` | Kept in reserve; the app starts no workers today (Draco and KTX2 decoders, which would, are excluded, see `load-model.ts`). Not covered by the suite. |
  | `object-src` | `'none'` | No plugins (`<object>`, `<embed>`). |
  | `frame-ancestors` | `'none'` | The app cannot be embedded (clickjacking). |
  | `base-uri` | `'none'` | An injected `<base>` cannot redirect relative addresses. |
  | `form-action` | `'self'` | Forms only go to the own server. |

- **Only what the E2E suite proved necessary was relaxed.** Both places are pinned in `web.test.ts` so that nothing more slips in unnoticed:
  1. **`style-src-elem 'self' 'unsafe-inline'`.** Modal dialogs (Radix `Dialog`/`AlertDialog`, via `react-remove-scroll-bar` and `react-style-singleton`) append a `<style>` to `<head>` on open that locks page scrolling. Its content contains the measured scrollbar width (`margin-right: 15px !important` or similar) and so differs per device; a hash in the policy is impossible. A nonce would require the server to rewrite `index.html` on every request and pass it to the library via `setNonce` from `get-nonce`. Without this relaxation every spec that opens a dialog failed. It applies only to `<style>` elements, not to `style="…"` attributes and not to scripts; `img-src`, `font-src` (via `default-src`) and `connect-src` stay on the own origin, so injected CSS cannot send anything out.
  2. **`connect-src 'self' data: blob:`.** `GLTFLoader` reads the `data:` buffer of an embedded `.gltf` (what Blender's "glTF Embedded" writes) and textures from buffer views (the loader turns them into a `blob:` address) with `fetch`. Without the relaxation the viewer cannot show such models ("Refused to connect to `data:…`" or `blob:…`). The viewer explicitly allows both (`allowedUrl` in `model-source.ts`); both schemes carry only data already inside the model, with no access to third parties. An E2E spec loads a `.gltf` with an embedded buffer and texture (`embeddedBoxGltf` in `e2e/data.ts`).
- **Stored files are no script or stylesheet of the shell** (#21). `script-src 'self'` and `style-src 'self'` accept anything from the own origin, and that includes the file routes (`/api/v1/blobs/…`, `…/files/…`, renditions, presigned and guest URLs); for a same-origin `<script src>` neither `nosniff` nor `attachment` nor the file's own CSP applies. So `download.ts`:
  - never sends a script or style type for a stored file: JavaScript types (`text/javascript`, `application/javascript`, `application/x-javascript`, `text/ecmascript`, …) and `text/css` go out as `text/plain; charset=utf-8`, which a browser with `nosniff` refuses to run or apply;
  - refuses requests with `Sec-Fetch-Dest` `script`, `style`, `worker`, `sharedworker`, `serviceworker`, `audioworklet`, `paintworklet` or `xslt` with 403 `destination_refused`;
  - serves only an allowlist inline (raster images, audio, video, `text/plain`, `model/*`); every other type, including all XML (`text/xsl` rendered as a styled page), SVG, HTML and PDF, is an attachment, so no stored file renders as a page on the instance's host. The viewers read files with `fetch` or media elements, which ignore `Content-Disposition`; the text viewer still shows `.js`, `.css` and `.xml`.

  An E2E spec (`file-serving.spec.ts`) embeds an uploaded script and stylesheet on the app shell and on the guest page and checks that neither takes effect.
- **E2E guard:** the `test` fixture (`e2e/fixtures.ts`) has an auto fixture that collects `securitypolicyviolation` events on every page of the context in every test (an init script reports them to the test at once, so a navigation or a closed tab cannot swallow them) and also watches console errors mentioning "Content Security Policy", including from workers. Before its check it flushes: one round trip to every open page, so a report already sent but not yet received still counts; contexts of their own (`openAs`, `visitor`) are checked before they close. A single violation fails the test without the specs knowing about it. Verified: an inline script deliberately added to `index.html` is blocked and fails the test.

Reasons:

- **One source, one place:** the headers are a constant next to the middleware that already sets `Cache-Control` for the shell; unit tests and E2E check the same string against a real browser.
- **Relaxations as narrow as possible:** `style-src-elem` instead of `style-src` keeps `style="…"` blocked; `data:`/`blob:` appear only in `connect-src` and `img-src`, not in `default-src` or `script-src`. `unsafe-inline` never applies to scripts.
- **The E2E guard instead of single checks:** a CSP breaks silently, only in the browser console. Because every spec checks it on the side, any future dependency or feature that needs something foreign or an inline script shows up in the test that introduces it.

## Rejected

- **Nonce for `style-src`:** a nonce per response means rewriting `index.html` on every request (instead of serving it via `serveStatic`) and carrying `get-nonce` as a dependency, only to allow a single `<style>` of the dialog library. The risk of `unsafe-inline` is low here because CSS without access to foreign hosts cannot leak anything and script stays blocked.
- **Hash of the dialogs' `<style>`:** its content depends on the measured scrollbar width and differs per device.
- **Dialogs without scroll lock (`modal={false}`)** or custom dialogs: changes behavior and accessibility (focus trap, `inert`) of the whole UI for one line in the policy.
- **`connect-src` without `data:`/`blob:` and forbidding embedded glTF:** Blender exports "glTF Embedded" as a common variant; the viewer should show it (F-31).
- **CSP in a `<meta>` tag of `index.html`:** no `frame-ancestors`, no headers for `/assets/`, and the dev server would get the policy as well.
- **Report-only phase and report endpoint** (`report-to`): the E2E suite catches violations before a release; a report endpoint is not needed.

## Consequences

- **A new dependency or feature that needs inline script, `eval`, WebAssembly, a foreign host or a `style="…"` attribute in HTML breaks the E2E test that first shows it.** An ADR then decides whether to relax the policy or build the feature differently; a silent `unsafe-*` is not an option.
- **`style-src-elem 'unsafe-inline'` remains a weakness:** injected HTML could restyle the UI (UI spoofing) but neither run script nor send data to third parties. It goes away once the dialogs get a nonce or the library no longer needs it.
- **Browsers without `style-src-elem`** (Safari before 15.4, Firefox before 108) ignore the directive and fall back to `style-src 'self'`: they block the dialogs' `<style>`. Dialogs still open, focus and close; only the page behind them is not locked against scrolling. No other style relies on the relaxation. The suite does not cover these browsers.
- **`img-src blob:`, `img-src data:` and `worker-src blob:` are not covered by the suite** (Chromium uses `connect-src`, the app starts no workers). Before removing them, test Safari and Firefox with a textured model.
- **The dev server (`pnpm dev`) does not check the CSP:** violations only show in `pnpm e2e` against the built server, in CI and locally.
- A reverse proxy in front of Kiste must not overwrite these headers; if it sets its own (for example HSTS), it only adds them.
- File responses keep `sandbox; default-src 'none'`; the shell CSP does not apply to them, and vice versa. A stored file can never be loaded as a script or stylesheet of the shell, whatever type its uploader declared.

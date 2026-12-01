import { expect, test } from "vitest";
import { pageAnchor, safeUrl } from "@/lib/safe-url";

test("allows absolute http, https and mailto addresses", () => {
  for (const url of [
    "http://example.com",
    "https://example.com/a?b=1#c",
    "HTTPS://EXAMPLE.COM",
    "mailto:team@example.com",
  ]) {
    expect(safeUrl(url), url).toBe(url);
  }
});

test("rejects script schemes, also disguised with mixed case, whitespace and tabs", () => {
  for (const url of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "\tjavascript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "\u0001javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    "blob:https://example.com/1234",
    "file:///etc/passwd",
    "ftp://example.com/file",
  ]) {
    expect(safeUrl(url), JSON.stringify(url)).toBeUndefined();
  }
});

test("rejects relative, protocol-relative and empty addresses: they lead nowhere in the app", () => {
  for (const url of [
    "",
    "/etc/passwd",
    "../up",
    "pics/a.png",
    "#anchor",
    "//evil.example/x",
    "?q=1",
  ]) {
    expect(safeUrl(url), JSON.stringify(url)).toBeUndefined();
  }
});

test("pageAnchor: in-page links (#…) only lead within the same document; anything else is none", () => {
  expect(pageAnchor("#setup")).toBe("setup");
  expect(pageAnchor("#user-content-fn-1")).toBe("user-content-fn-1");
  // URL-encoded ids (here with German umlauts, as Unicode test data) arrive decoded; nonsense stays as it is.
  expect(pageAnchor("#gr%C3%B6%C3%9Fe")).toBe("größe");
  expect(pageAnchor("#50%")).toBe("50%");
  for (const url of [
    "#",
    "",
    "setup",
    "/p#x",
    "?q=1#x",
    "https://example.com/#x",
    "javascript:x",
  ]) {
    expect(pageAnchor(url), JSON.stringify(url)).toBeUndefined();
  }
  // `safeUrl` stays strict: an anchor is not an allowed link, only a jump within the document.
  expect(safeUrl("#setup")).toBeUndefined();
});

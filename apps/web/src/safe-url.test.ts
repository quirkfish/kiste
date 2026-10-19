import { expect, test } from "vitest";
import { safeUrl } from "@/lib/safe-url";

test("erlaubt absolute http-, https- und mailto-Adressen", () => {
  for (const url of [
    "http://example.com",
    "https://example.com/a?b=1#c",
    "HTTPS://EXAMPLE.COM",
    "mailto:team@example.com",
  ]) {
    expect(safeUrl(url), url).toBe(url);
  }
});

test("lehnt Skript-Schemata ab, auch getarnt mit Groß-/Kleinschreibung, Leerraum und Tabs", () => {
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

test("lehnt relative, protokollrelative und leere Adressen ab: Sie führen in der App nirgends hin", () => {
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

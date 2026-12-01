import { expect, test } from "vitest";
import { linkWarnings } from "./lib/links";

test.each([
  ["https://kiste.example", undefined],
  ["http://kiste.example", "http"],
  ["http://localhost:3000", "localhost"],
  ["https://localhost", "localhost"],
  ["http://127.0.0.1:3000", "localhost"],
  ["http://[::1]:3000", "localhost"],
  ["https://kiste.example/invitation#t=inv_x", undefined],
  ["https://kiste.example:8443/invitation#t=inv_x", undefined],
  ["http://kiste.example/invitation#t=inv_x", "http"],
  ["http://192.168.1.20:3000/invitation#t=inv_x", "http"],
  ["http://localhost:3000/invitation#t=inv_x", "localhost"],
  ["https://localhost/invitation#t=inv_x", "localhost"],
  ["http://127.0.0.1:3000/invitation#t=inv_x", "localhost"],
  ["http://[::1]:3000/invitation#t=inv_x", "localhost"],
  ["not a link", undefined],
])("linkWarnings(%s) = %s", (url, expected) => {
  expect(linkWarnings(url)).toBe(expected);
});

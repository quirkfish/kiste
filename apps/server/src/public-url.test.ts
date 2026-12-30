// Without KISTE_PUBLIC_URL (ADR 0038): Kiste answers under every address it is opened at.
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const ADMIN = { handle: "robin", name: "Robin", password: "secret-enough" };
/** The main case: a NAS on the home network, opened by IP address, without https. */
const NAS = "http://192.168.1.5:3000";

/** Signs in once and returns a function that sends a change with that session and the given headers. */
async function signedIn(publicUrl: string | null = null) {
  const t = testApp({ publicUrl });
  const setup = await t.app.request(`${NAS}/api/v1/setup`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(ADMIN),
  });
  const cookie = setup.headers.get("set-cookie")?.split(";")[0] ?? "";
  let n = 0;
  const change = (address: string, headers: Record<string, string>) =>
    t.app.request(`${address}/api/v1/projects`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ name: `Project ${++n}` }),
    });
  return { ...t, change };
}

describe("own origin without KISTE_PUBLIC_URL (CSRF)", () => {
  test.each([
    ["IP address over http", NAS, { Origin: NAS }, 201],
    ["name on the home network", "http://nas.lan", { Origin: "http://nas.lan" }, 201],
    [
      "https behind a proxy that rewrites Host",
      "http://127.0.0.1:3000",
      { Origin: "https://kiste.example", "Sec-Fetch-Site": "same-origin" },
      201,
    ],
    ["no origin", NAS, {}, 403],
    ["opaque origin", NAS, { Origin: "null" }, 403],
    ["foreign site", NAS, { Origin: "http://evil.example" }, 403],
    ["another app on the same NAS", NAS, { Origin: "http://192.168.1.5:8080" }, 403],
    [
      "another app on the default port",
      "http://192.168.1.5",
      { Origin: "http://192.168.1.5:3000" },
      403,
    ],
    ["https without Sec-Fetch-Site", "http://kiste.lan", { Origin: "https://kiste.lan" }, 403],
    [
      "the plain http page of the same name",
      "http://kiste.example",
      { Origin: "http://kiste.example", "Sec-Fetch-Site": "cross-site" },
      403,
    ],
    [
      "a subdomain",
      "http://localhost:3000",
      { Origin: "http://localhost:3000", "Sec-Fetch-Site": "same-site" },
      403,
    ],
    ["Sec-Fetch-Site without an origin", NAS, { "Sec-Fetch-Site": "same-origin" }, 403],
  ])("%s", async (_, address, headers, status) => {
    const { change } = await signedIn();
    expect((await change(address, headers as Record<string, string>)).status).toBe(status);
  });

  test("with KISTE_PUBLIC_URL only that address counts, whatever the request says", async () => {
    const { change } = await signedIn("https://kiste.example");
    expect((await change(NAS, { Origin: NAS })).status).toBe(403);
    const other = { Origin: NAS, "Sec-Fetch-Site": "same-origin" };
    expect((await change(NAS, other)).status).toBe(403);
    expect((await change(NAS, { Origin: "https://kiste.example" })).status).toBe(201);
  });
});

describe("address in links without KISTE_PUBLIC_URL", () => {
  const asset = async (address: string, headers: Record<string, string> = {}) => {
    const { app, api } = testApp({ publicUrl: null });
    await api("POST", "/projects", { name: "Moonbase" });
    const res = await app.request(`${address}/api/v1/assets`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_TOKEN}`,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ project: "moonbase", name: "Anchor", type: "image" }),
    });
    return ((await res.json()) as { url: string }).url;
  };

  test("is the one the request came to", async () => {
    expect(await asset(NAS)).toBe(`${NAS}/p/moonbase/a/anchor`);
    expect(await asset("http://localhost:3000")).toBe("http://localhost:3000/p/moonbase/a/anchor");
  });

  test("has https if the proxy says so or the page was opened with it", async () => {
    const url = "https://kiste.example/p/moonbase/a/anchor";
    expect(await asset("http://kiste.example", { "X-Forwarded-Proto": "https" })).toBe(url);
    expect(await asset("http://kiste.example", { "X-Forwarded-Proto": "https, http" })).toBe(url);
    const page = { Origin: "https://kiste.example", "Sec-Fetch-Site": "same-origin" };
    expect(await asset("http://127.0.0.1:3000", page)).toBe(url);
  });

  test("does not follow the origin of another page", async () => {
    expect(await asset(NAS, { Origin: "https://evil.example" })).toBe(`${NAS}/p/moonbase/a/anchor`);
  });

  test("a presigned URL over MCP points to the address the agent uses", async () => {
    const { app, api } = testApp({ publicUrl: null });
    await api("POST", "/projects", { name: "Moonbase" });
    await api("POST", "/assets", { project: "moonbase", name: "Anchor", type: "image" });
    const agent = await api("POST", "/agents", { handle: "claude", name: "Claude" });
    const token = await api("POST", `/agents/${agent.body.id}/tokens`, {
      name: "mcp",
      scopes: ["read", "write", "comment"],
    });
    const res = await app.request(`${NAS}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.body.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "upload_version",
          arguments: { asset: "moonbase/anchor", path: "anchor.png", mime: "image/png" },
        },
      }),
    });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain("http");
    expect(text).not.toContain("localhost");
    expect(text).toContain(NAS);
  });
});

describe("session cookie without KISTE_PUBLIC_URL", () => {
  const login = async (address: string, headers: Record<string, string>) => {
    const { app, api } = testApp({ publicUrl: null });
    await api("POST", "/setup", ADMIN);
    const res = await app.request(`${address}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ handle: ADMIN.handle, password: ADMIN.password }),
    });
    return { status: res.status, cookie: res.headers.get("set-cookie") };
  };

  test("is Secure with https only: over plain http the browser would drop it", async () => {
    const plain = await login(NAS, { Origin: NAS });
    expect(plain.status).toBe(200);
    expect(plain.cookie).not.toContain("Secure");
    const page = { Origin: "https://kiste.example", "Sec-Fetch-Site": "same-origin" };
    expect((await login("http://kiste.example", page)).cookie).toContain("Secure");
  });

  /** One browser on a host name that leads to Kiste over http and https, with a jar that follows the rules for `Secure`. */
  async function browser() {
    const { app, api, db } = testApp({ publicUrl: null });
    await api("POST", "/setup", ADMIN);
    const jar = new Map<string, { value: string; secure: boolean }>();
    const request = async (
      scheme: "http" | "https",
      method: string,
      path: string,
      body?: object,
    ) => {
      const https = scheme === "https";
      const page = https
        ? { Origin: "https://nas.example", "Sec-Fetch-Site": "same-origin" }
        : { Origin: "http://nas.example" };
      const res = await app.request(`http://nas.example/api/v1${path}`, {
        method,
        headers: {
          Cookie: [...jar]
            .filter(([, cookie]) => https || !cookie.secure)
            .map(([name, cookie]) => `${name}=${cookie.value}`)
            .join("; "),
          "Content-Type": "application/json",
          // Browsers leave out `Origin` on their own GET requests, and this proxy sends no `X-Forwarded-Proto`.
          ...(method === "GET" ? {} : page),
        },
        body: body && JSON.stringify(body),
      });
      for (const line of res.headers.getSetCookie()) {
        const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
        const secure = /; Secure/.test(line);
        if (!https && (secure || jar.get(name)?.secure)) continue;
        if (/Max-Age=0/.test(line)) jar.delete(name);
        else jar.set(name, { value, secure });
      }
      return res.status;
    };
    return {
      db,
      jar,
      login: (scheme: "http" | "https") =>
        request(scheme, "POST", "/auth/login", {
          handle: ADMIN.handle,
          password: ADMIN.password,
        }),
      logout: (scheme: "http" | "https") => request(scheme, "POST", "/auth/logout"),
      me: (scheme: "http" | "https") => request(scheme, "GET", "/auth/me"),
    };
  }

  test("signing in over https does not lock out http on the same host name, nor the other way round", async () => {
    const b = await browser();
    expect([await b.login("https"), await b.me("https")]).toEqual([200, 200]);
    expect([await b.login("http"), await b.me("http")]).toEqual([200, 200]);
    expect(await b.me("https")).toBe(200);
    expect(await b.logout("https")).toBe(204);
    expect([await b.me("https"), await b.me("http")]).toEqual([401, 401]);
    expect([...b.jar.keys()]).toEqual([]);
  });

  test("a Secure cookie that version 0.3 set under the plain name gives way and does not lock out http", async () => {
    const b = await browser();
    await b.login("http");
    const old = b.jar.get("kiste_session");
    b.jar.set("kiste_session", { value: old?.value ?? "", secure: true });
    expect(await b.login("https")).toBe(200);
    expect([...b.jar.keys()]).toEqual(["__Host-kiste_session"]);
    expect([await b.login("http"), await b.me("http"), await b.me("https")]).toEqual([
      200, 200, 200,
    ]);
  });

  test("renewing the session keeps the cookie Secure behind a proxy that does not announce https", async () => {
    const b = await browser();
    await b.login("https");
    b.db.$client.prepare("update sessions set last_seen_at = last_seen_at - 7200000").run();
    expect(await b.me("https")).toBe(200);
    expect([...b.jar.values()].map((cookie) => cookie.secure)).toEqual([true]);
  });
});

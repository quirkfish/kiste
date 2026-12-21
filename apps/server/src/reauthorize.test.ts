import { getProject, removeMember, revokeApiToken } from "@kiste/core/db";
import { afterAll, describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "./testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterAll(() => {
  for (const t of apps) t.db.$client.close();
});

async function setup() {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Moonbase" });
  const sha = await t.upload("png", "image/png");
  const version = { files: [{ path: "a.png", sha256: sha, role: "main" }] };
  const { body: anchor } = await t.api("POST", "/assets", {
    project: "moonbase",
    name: "Anchor",
    version,
  });
  return { ...t, anchor: anchor as { id: string }, version };
}

/**
 * Sends a JSON body in two parts: the first byte at once, the rest only after `release()`. `sent` resolves once the
 * server has pulled the first byte, i.e. once `authenticate` and `authorize` have passed.
 */
function stalled(
  app: ReturnType<typeof testApp>["app"],
  path: string,
  headers: Record<string, string>,
  json: unknown,
) {
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  let release = () => {};
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let firstPulled = () => {};
  const sent = new Promise<void>((resolve) => {
    firstPulled = resolve;
  });
  let step = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        step++;
        if (step === 1) {
          controller.enqueue(bytes.slice(0, 1));
          firstPulled();
        } else if (step === 2) {
          await open;
          controller.enqueue(bytes.slice(1));
        } else {
          controller.close();
        }
      },
    },
    { highWaterMark: 0 },
  );
  const response = app.request(`/api/v1${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
    duplex: "half",
  } as RequestInit);
  return { response, sent, release };
}

describe("authorize again after the body arrived (S-10)", () => {
  test("token revoked while the body is in transit → 401, no version written", async () => {
    const { app, db, anchor, version, agent, token } = await setup();
    const bot = agent("comfy-bot");
    const bearer = token(bot.id);
    const versions = () =>
      db.$client.prepare("select count(*) as n from versions where asset_id = ?").get(anchor.id);
    const before = versions();

    const request = stalled(
      app,
      `/assets/${anchor.id}/versions`,
      { Authorization: `Bearer ${bearer.token}` },
      version,
    );
    await request.sent;
    revokeApiToken(db, bot.id, bearer.id);
    request.release();
    const res = await request.response;
    expect(res.status).toBe(401);
    expect(versions()).toEqual(before);

    // Without the revocation the same stalled request goes through.
    const other = token(bot.id);
    const fine = stalled(
      app,
      `/assets/${anchor.id}/versions`,
      { Authorization: `Bearer ${other.token}` },
      version,
    );
    await fine.sent;
    fine.release();
    expect((await fine.response).status).toBe(201);
  });

  test("member removed while the body is in transit → no comment written", async () => {
    const { app, db, anchor, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const comments = () => db.$client.prepare("select count(*) as n from comments").get();

    const request = stalled(
      app,
      `/assets/${anchor.id}/comments`,
      { Cookie: anna.cookie, Origin: TEST_PUBLIC_URL },
      { body: "still here?" },
    );
    await request.sent;
    removeMember(db, getProject(db, "moonbase").id, anna.id);
    request.release();
    const res = await request.response;
    // Not a member any more: the asset is invisible to her, as for a fresh request.
    expect(res.status).toBe(404);
    expect(comments()).toEqual({ n: 0 });
  });
});

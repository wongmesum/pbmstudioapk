import express from "express";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerStorageProxy } from "../server/_core/storageProxy";

vi.mock("../server/_core/env", () => ({
  ENV: {
    forgeApiUrl: "https://forge.test/",
    forgeApiKey: "forge-test-key",
  },
}));

type User = { id: number };
let server: Server | null = null;

function mockForge(response: Response) {
  const originalFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return url.startsWith("https://forge.test/")
      ? Promise.resolve(response)
      : originalFetch(input, init);
  });
}

async function start(authenticateRequest: (req: never) => Promise<User>) {
  const app = express();
  registerStorageProxy(app, authenticateRequest as never);
  server = app.listen(0);
  await new Promise<void>((resolve) => server?.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing test port");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (!server) return;
  await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  server = null;
});

describe("private storage proxy", () => {
  it("rejects an unauthenticated private media request before contacting Forge", async () => {
    const forge = mockForge(new Response("not used", { status: 500 }));
    const base = await start(async () => { throw new Error("no session"); });
    const response = await fetch(`${base}/manus-storage/users/7/media/photo.jpg`, { redirect: "manual" });
    expect(response.status).toBe(401);
    expect(forge.mock.calls.filter(([input]) => String(input).startsWith("https://forge.test/")).length).toBe(0);
  });

  it("rejects another user's private media", async () => {
    const forge = mockForge(new Response("not used", { status: 500 }));
    const base = await start(async () => ({ id: 8 }));
    const response = await fetch(`${base}/manus-storage/users/7/media/photo.jpg`, { redirect: "manual" });
    expect(response.status).toBe(403);
    expect(forge.mock.calls.filter(([input]) => String(input).startsWith("https://forge.test/")).length).toBe(0);
  });

  it("redirects only after the authenticated owner check succeeds", async () => {
    const forge = mockForge(
      new Response(JSON.stringify({ url: "https://signed.test/object" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const base = await start(async () => ({ id: 7 }));
    const response = await fetch(`${base}/manus-storage/users/7/media/photo.jpg`, { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://signed.test/object");
    const forgeCalls = forge.mock.calls.filter(([input]) => String(input).startsWith("https://forge.test/"));
    expect(forgeCalls).toHaveLength(1);
    expect(forgeCalls[0]?.[1]).toMatchObject({
      headers: { Authorization: "Bearer forge-test-key" },
    });
  });

  it("keeps non-user storage keys on the existing Forge redirect path", async () => {
    mockForge(new Response(JSON.stringify({ url: "https://signed.test/public" }), { status: 200 }));
    const base = await start(async () => { throw new Error("must not authenticate public key"); });
    const response = await fetch(`${base}/manus-storage/generated/asset.png`, { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://signed.test/public");
  });
});

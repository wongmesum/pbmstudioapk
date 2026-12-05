import { describe, expect, it } from "vitest";
import {
  DEFAULT_STUDIO_URL,
  isExternalLink,
  isStudioOrigin,
  normalizeStudioUrl,
  parseDownloadPayload,
  safeFilename,
} from "../lib/studio-policy";
import { buildStudioDownloadBridge } from "../lib/studio-bridge";
import vm from "node:vm";

describe("Studio server HTTPS", () => {
  it("normalizes the original deployment", () =>
    expect(
      normalizeStudioUrl("  https://studio.bangalimin.com/bangalimin  "),
    ).toBe(DEFAULT_STUDIO_URL));
  it.each([
    "http://studio.bangalimin.com",
    "javascript:alert(1)",
    "https://admin:pass@studio.bangalimin.com",
    "file:///etc/passwd",
    "https://studio.bangalimin.com/?token=private",
    "https://studio.bangalimin.com/#token",
  ])("rejects unsafe URL %s", (value) =>
    expect(() => normalizeStudioUrl(value)).toThrow(),
  );
  it("does not confuse sibling domains or HTTP with the trusted origin", () => {
    expect(
      isStudioOrigin(DEFAULT_STUDIO_URL + "audio", DEFAULT_STUDIO_URL),
    ).toBe(true);
    expect(
      isStudioOrigin(
        "https://studio.bangalimin.com.evil.test",
        DEFAULT_STUDIO_URL,
      ),
    ).toBe(false);
    expect(
      isStudioOrigin("http://studio.bangalimin.com", DEFAULT_STUDIO_URL),
    ).toBe(false);
  });
  it("allows only supported external schemes", () => {
    expect(isExternalLink("mailto:studio@example.com")).toBe(true);
    expect(isExternalLink("https://example.com")).toBe(true);
    expect(isExternalLink("intent://dangerous")).toBe(false);
    expect(isExternalLink("javascript:alert(1)")).toBe(false);
  });
});
describe("Android export payload", () => {
  it("sanitizes filenames and accepts a valid blob payload", () => {
    expect(safeFilename("../../track.mp3")).toBe("track.mp3");
    const value = parseDownloadPayload(
      JSON.stringify({
        type: "download",
        filename: "track.mp3",
        mime: "audio/mpeg",
        base64: "YWJj",
      }),
    );
    expect(value.filename).toBe("track.mp3");
  });
  it("rejects malformed and empty data", () => {
    for (const base64 of ["", "***", "YWJj\n", "A"])
      expect(() =>
        parseDownloadPayload(
          JSON.stringify({
            type: "download",
            filename: "x",
            mime: "audio/mpeg",
            base64,
          }),
        ),
      ).toThrow();
    expect(() => parseDownloadPayload("not-json")).toThrow();
  });
  it("falls back on invalid MIME and cleans control characters", () => {
    expect(safeFilename("../a\n.mp3")).toBe("a_.mp3");
    expect(
      parseDownloadPayload(
        JSON.stringify({
          type: "download",
          filename: "x",
          mime: "bad\nheader",
          base64: "YWJj",
        }),
      ).mime,
    ).toBe("application/octet-stream");
  });
  it("rejects over-sized input before JSON parsing", () =>
    expect(() => parseDownloadPayload("x".repeat(45 * 1024 * 1024))).toThrow(
      /32 MB/,
    ));
});
describe("WebView download bridge", () => {
  it("is valid JavaScript, attaches once, and captures download anchors", () => {
    const listeners: Record<string, Function> = {};
    const window: Record<string, unknown> = {
      open: () => null,
      ReactNativeWebView: { postMessage: () => undefined },
    };
    window.top = window;
    const context = {
      window,
      document: {
        addEventListener: (name: string, fn: Function) => {
          listeners[name] = fn;
        },
      },
    };
    const script = buildStudioDownloadBridge("test-token");
    vm.runInNewContext(script, context);
    const click = listeners.click;
    expect(click).toBeTypeOf("function");
    vm.runInNewContext(script, context);
    expect(listeners.click).toBe(click);
  });
  it("does not install the token bridge inside an iframe", () => {
    const context = { window: { top: {} }, document: {} };
    vm.runInNewContext(buildStudioDownloadBridge("secret-token"), context);
    expect(context.window).not.toHaveProperty("__studioExportFile");
  });
  it("captures a detached anchor filename and sends an authenticated payload", async () => {
    const messages: Record<string, unknown>[] = [];
    let originalClicks = 0;
    class Anchor {
      href = "blob:example";
      hasAttribute() {
        return true;
      }
      getAttribute() {
        return "lyrics.txt";
      }
      click() {
        originalClicks++;
      }
    }
    class Reader {
      result = "data:text/plain;base64,YWJj";
      onload: (() => void) | null = null;
      readAsDataURL() {
        this.onload?.();
      }
    }
    const window: Record<string, unknown> = {
      open: () => null,
      ReactNativeWebView: {
        postMessage: (raw: string) => messages.push(JSON.parse(raw)),
      },
    };
    window.top = window;
    let reads = 0;
    const context = {
      window,
      document: { addEventListener: () => undefined },
      HTMLAnchorElement: Anchor,
      FileReader: Reader,
      Blob,
      AbortController,
      setTimeout,
      clearTimeout,
      fetch: async () => ({
        ok: true,
        headers: {
          get: (name: string) =>
            name === "content-type" ? "text/plain" : null,
        },
        body: {
          getReader: () => ({
            read: async () =>
              reads++
                ? { done: true }
                : { done: false, value: new Uint8Array([97, 98, 99]) },
          }),
        },
      }),
    };
    vm.runInNewContext(buildStudioDownloadBridge("token-123"), context);
    new Anchor().click();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(originalClicks).toBe(0);
    expect(
      messages.find((message) => message.type === "download"),
    ).toMatchObject({
      filename: "lyrics.txt",
      token: "token-123",
      base64: "YWJj",
    });
    new Anchor().click();
    expect(messages.at(-1)?.type).toBe("download-busy");
  });
  it("cancels a stream larger than the limit before constructing a blob", async () => {
    const messages: Record<string, unknown>[] = [];
    let cancelled = false;
    let blobCreated = false;
    const window: Record<string, unknown> = {
      open: () => null,
      ReactNativeWebView: {
        postMessage: (raw: string) => messages.push(JSON.parse(raw)),
      },
    };
    window.top = window;
    const context = {
      window,
      document: { addEventListener: () => undefined },
      AbortController,
      setTimeout,
      clearTimeout,
      Blob: class {
        constructor() {
          blobCreated = true;
        }
      },
      fetch: async () => ({
        ok: true,
        headers: { get: () => null },
        body: {
          getReader: () => ({
            read: async () => ({
              done: false,
              value: { byteLength: 33 * 1024 * 1024 },
            }),
            cancel: async () => {
              cancelled = true;
            },
          }),
        },
      }),
    };
    vm.runInNewContext(buildStudioDownloadBridge("token-limit"), context);
    await (
      window.__studioExportFile as (url: string, name: string) => Promise<void>
    )("https://studio.bangalimin.com/large", "large.wav");
    expect(cancelled).toBe(true);
    expect(blobCreated).toBe(false);
    expect(messages.at(-1)?.type).toBe("download-error");
  });
});

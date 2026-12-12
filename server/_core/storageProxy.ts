import type { Express, Request } from "express";
import { sdk, type AuthenticatedUser } from "./sdk";
import { ENV } from "./env";

type AuthenticateRequest = (req: Request) => Promise<AuthenticatedUser>;

function privateMediaOwner(key: string): number | null {
  const match = /^users\/(\d+)\/media\//.exec(key);
  return match ? Number(match[1]) : null;
}

export function registerStorageProxy(
  app: Express,
  authenticateRequest: AuthenticateRequest = (req) => sdk.authenticateRequest(req),
) {
  app.get("/manus-storage/*", async (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    if (!key || key.includes("..") || key.includes("\\")) {
      res.status(400).send("Invalid storage key");
      return;
    }

    const ownerId = privateMediaOwner(key);
    if (ownerId !== null) {
      try {
        const user = await authenticateRequest(req);
        if (user.id !== ownerId) {
          res.status(403).send("Forbidden");
          return;
        }
      } catch {
        res.status(401).send("Authentication required");
        return;
      }
    }

    if (!ENV.forgeApiUrl || !ENV.forgeApiKey) {
      res.status(500).send("Storage proxy not configured");
      return;
    }

    try {
      const forgeUrl = new URL(
        "v1/storage/presign/get",
        ENV.forgeApiUrl.replace(/\/+$/, "") + "/",
      );
      forgeUrl.searchParams.set("path", key);

      const forgeResp = await fetch(forgeUrl, {
        headers: { Authorization: `Bearer ${ENV.forgeApiKey}` },
      });

      if (!forgeResp.ok) {
        await forgeResp.body?.cancel().catch(() => undefined);
        console.error("[StorageProxy] forge request failed");
        res.status(502).send("Storage backend error");
        return;
      }

      const { url } = (await forgeResp.json()) as { url: string };
      if (!url) {
        res.status(502).send("Empty signed URL from backend");
        return;
      }

      res.set("Cache-Control", "private, no-store");
      res.redirect(307, url);
    } catch {
      console.error("[StorageProxy] failed");
      res.status(502).send("Storage proxy error");
    }
  });
}

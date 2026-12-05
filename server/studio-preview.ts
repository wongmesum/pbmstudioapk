import express, { type Express } from "express";
import path from "node:path";
import { existsSync } from "node:fs";
import { request } from "node:https";
import largeAssets from "../legacy/large-assets.json";

export function registerStudioPreview(app: Express) {
  const root = path.resolve(process.cwd(), "legacy/site");
  const backendRequired: express.RequestHandler = (_req, res) => {
    res.status(503).json({
      error: {
        code: "preview_backend_not_connected",
        message:
          "Snapshot preview tidak menjalankan backend produksi. Aplikasi Android terhubung ke server HTTPS Studio Bangalimin.",
      },
    });
  };
  for (const base of ["/bangalimin", "/bangpay", ""]) {
    for (const route of ["/api", "/_serverFn", "/sb"]) {
      if (!base && route === "/api") continue; // Preserve the managed starter's API.
      app.use(base + route, backendRequired);
    }
  }
  for (const asset of largeAssets) {
    const routes = ["/bangalimin/", "/bangpay/", "/"].map(
      (base) => base + asset.path,
    );
    app.get(routes, (req, res) => {
      const local = path.join(root, asset.path);
      if (existsSync(local)) {
        res.sendFile(local);
        return;
      }
      // Fixed public asset map only: never forward cookies, authorization or arbitrary URLs.
      const upstream = request(
        asset.url,
        {
          method: req.method,
          headers: req.headers.range ? { range: req.headers.range } : {},
        },
        (source) => {
          res.status(source.statusCode || 502);
          res.type(
            asset.path.endsWith(".wasm")
              ? "application/wasm"
              : "application/octet-stream",
          );
          for (const name of [
            "content-length",
            "content-range",
            "accept-ranges",
            "cache-control",
          ]) {
            const value = source.headers[name];
            if (value) res.setHeader(name, value);
          }
          source.on("error", () => res.destroy());
          source.pipe(res);
        },
      );
      upstream.setTimeout(30000, () =>
        upstream.destroy(new Error("Asset request timed out")),
      );
      upstream.on("error", () => {
        if (!res.headersSent)
          res.status(502).send("Aset publik belum dapat diambil.");
        else res.destroy();
      });
      res.on("close", () => {
        if (!res.writableEnded) upstream.destroy();
      });
      upstream.end();
    });
  }
  app.get(["/~flock.js", "/bangalimin/~flock.js"], (_req, res) =>
    res.type("application/javascript").send(""),
  );
  app.post(
    ["/__l5e/trackevents", "/bangalimin/__l5e/trackevents"],
    (_req, res) => res.sendStatus(204),
  );
  app.use("/bangalimin", express.static(root));
  app.use("/bangpay", express.static(root));
  for (const folder of ["assets", "wasm", "__l5e", "ffmpeg", "~api"]) {
    app.use("/" + folder, express.static(path.join(root, folder)));
  }
  app.get(["/favicon.png", "/favicon.ico"], (_req, res) =>
    res.sendFile(path.join(root, "favicon.png")),
  );
  app.get(["/bangalimin/*", "/bangpay/*"], (_req, res) =>
    res.sendFile(path.join(root, "index.html")),
  );
}

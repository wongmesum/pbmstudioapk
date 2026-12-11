import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const enabled = Boolean(testDatabaseUrl);

describe.skipIf(!enabled)("PostgreSQL sync E2E", () => {
  it("pushes a draft and reads it back through sync.pull", async () => {
    if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is required");
    if (!/postgres(?:ql)?:\/\//.test(testDatabaseUrl)) {
      throw new Error("TEST_DATABASE_URL must be a PostgreSQL connection string");
    }

    process.env.DATABASE_URL = testDatabaseUrl;
    const migration = await readFile(
      new URL("../drizzle/migrations-postgresql/0000_initial_offline_sync.sql", import.meta.url),
      "utf8",
    );
    const sql = postgres(testDatabaseUrl, { max: 1 });
    try {
      await sql.unsafe(migration);
      await sql`TRUNCATE TABLE sync_cursors, sync_operations, offline_media, offline_drafts, users RESTART IDENTITY CASCADE`;
      await sql`
        INSERT INTO users ("openId", "name", "email", "loginMethod", "role")
        VALUES ('e2e-user', 'E2E User', 'e2e@example.test', 'test', 'user')
      `;

      const { appRouter } = await import("../server/routers");
      const caller = appRouter.createCaller({
        req: {} as never,
        res: {} as never,
        user: {
          id: 1,
          openId: "e2e-user",
          name: "E2E User",
          email: "e2e@example.test",
          loginMethod: "test",
          role: "user",
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        },
      });

      const pushed = await caller.sync.push({
        deviceId: "e2e-device",
        operations: [
          {
            operationId: "draft.upsert-e2e-1",
            type: "draft.upsert",
            entityId: "draft-e2e-1",
            baseVersion: 0,
            payload: { title: "E2E", body: "PostgreSQL sync" },
          },
        ],
      });
      expect(pushed.accepted).toEqual(["draft.upsert-e2e-1"]);

      const pulled = await caller.sync.pull({ deviceId: "e2e-device", cursor: null });
      expect(pulled.drafts).toHaveLength(1);
      expect(pulled.drafts[0]).toMatchObject({
        entityId: "draft-e2e-1",
        body: "PostgreSQL sync",
        version: 1,
      });

      const repeated = await caller.sync.push({
        deviceId: "e2e-device",
        operations: [
          {
            operationId: "draft.upsert-e2e-1",
            type: "draft.upsert",
            entityId: "draft-e2e-1",
            baseVersion: 0,
            payload: { title: "E2E", body: "PostgreSQL sync" },
          },
        ],
      });
      expect(repeated.alreadyApplied).toEqual(["draft.upsert-e2e-1"]);
    } finally {
      await sql`TRUNCATE TABLE sync_cursors, sync_operations, offline_media, offline_drafts, users RESTART IDENTITY CASCADE`.catch(
        () => undefined,
      );
      await sql.end();
    }
  });
});

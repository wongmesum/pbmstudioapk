import { createHash } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  offlineDrafts,
  offlineMedia,
  syncCursors,
  syncOperations,
} from "../drizzle/schema";
import { storageGetSignedUrl, storagePrepareUpload } from "./storage";
import { getDb } from "./db";
import { protectedProcedure, router } from "./_core/trpc";

const MAX_BATCH = 100;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const mediaTypes = [
  "audio/",
  "video/",
  "image/",
] as const;
const operationTypes = [
  "draft.upsert",
  "draft.delete",
  "media.register",
  "media.delete",
] as const;

const draftPayload = z
  .object({
    title: z.string().max(500).nullable().optional(),
    body: z.string().max(2_000_000),
  })
  .strict();

const mediaPayload = z
  .object({
    name: z.string().min(1).max(500),
    mimeType: z.string().min(1).max(255),
    size: z.number().int().nonnegative().max(MAX_MEDIA_BYTES),
    storageKey: z.string().min(1).max(1000).optional(),
  })
  .strict();

const operation = z.object({
  operationId: z.string().min(1).max(255),
  type: z.enum(operationTypes),
  entityId: z.string().min(1).max(128),
  baseVersion: z.number().int().nonnegative(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string().datetime().optional(),
});

const pushInput = z.object({
  deviceId: z.string().min(1).max(128),
  cursor: z.string().datetime().nullable().optional(),
  operations: z.array(operation).min(1).max(MAX_BATCH),
});

const pullInput = z.object({
  deviceId: z.string().min(1).max(128),
  cursor: z.string().datetime().nullable().optional(),
});

const mediaUploadInput = z.object({
  entityId: z.string().min(1).max(128),
  name: z.string().min(1).max(500),
  mimeType: z.string().min(1).max(255),
  size: z.number().int().positive().max(MAX_MEDIA_BYTES),
});

function databaseUnavailable(): never {
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: "Database sync is not configured",
  });
}

function requestHash(input: z.infer<typeof operation>): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        type: input.type,
        entityId: input.entityId,
        baseVersion: input.baseVersion,
        payload: input.payload,
      }),
    )
    .digest("hex");
}

function assertMediaType(mimeType: string): void {
  if (!mediaTypes.some((prefix) => mimeType.startsWith(prefix))) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only audio, video, and image media are supported",
    });
  }
}

function assertOwnedStorageKey(userId: number, entityId: string, storageKey: string): void {
  const prefix = `users/${userId}/media/${entityId}/`;
  if (!storageKey.startsWith(prefix)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Invalid media storage key" });
  }
}

async function recordOperation(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  userId: number,
  deviceId: string,
  input: z.infer<typeof operation>,
  result: Record<string, unknown>,
  hash: string,
) {
  await db
    .insert(syncOperations)
    .values({
      userId,
      operationId: input.operationId,
      deviceId,
      type: input.type,
      entityId: input.entityId,
      payload: input.payload,
      requestHash: hash,
      result,
    })
    .onConflictDoNothing({
      target: [syncOperations.userId, syncOperations.operationId],
    });
}

export const syncRouter = router({
  push: protectedProcedure.input(pushInput).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) databaseUnavailable();

    const accepted: string[] = [];
    const alreadyApplied: string[] = [];
    const conflicts: Array<Record<string, unknown>> = [];
    const rejected: Array<Record<string, string>> = [];

    for (const item of input.operations) {
      const hash = requestHash(item);
      const previous = await db
        .select()
        .from(syncOperations)
        .where(
          and(
            eq(syncOperations.userId, ctx.user.id),
            eq(syncOperations.operationId, item.operationId),
          ),
        )
        .limit(1);

      if (previous[0]) {
        if (previous[0].requestHash === hash) {
          alreadyApplied.push(item.operationId);
        } else {
          rejected.push({ operationId: item.operationId, code: "OPERATION_REUSE" });
        }
        continue;
      }

      let result: Record<string, unknown>;
      try {
        if (item.type === "draft.upsert" || item.type === "draft.delete") {
          const existing = await db
            .select()
            .from(offlineDrafts)
            .where(
              and(
                eq(offlineDrafts.userId, ctx.user.id),
                eq(offlineDrafts.entityId, item.entityId),
              ),
            )
            .limit(1);
          const row = existing[0];

          if (row && row.version !== item.baseVersion) {
            result = { code: "CONFLICT", serverVersion: row.version, serverSnapshot: row };
            conflicts.push({ operationId: item.operationId, entityId: item.entityId, ...result });
          } else if (item.type === "draft.upsert") {
            const payload = draftPayload.parse(item.payload);
            if (row) {
              await db
                .update(offlineDrafts)
                .set({
                  title: payload.title ?? null,
                  body: payload.body,
                  version: row.version + 1,
                  deletedAt: null,
                  updatedAt: new Date(),
                })
                .where(eq(offlineDrafts.id, row.id));
            } else if (item.baseVersion === 0) {
              await db.insert(offlineDrafts).values({
                userId: ctx.user.id,
                entityId: item.entityId,
                title: payload.title ?? null,
                body: payload.body,
              });
            } else {
              result = { code: "VERSION_NOT_FOUND" };
              rejected.push({ operationId: item.operationId, code: "VERSION_NOT_FOUND" });
              await recordOperation(db, ctx.user.id, input.deviceId, item, result, hash);
              continue;
            }
            result = { code: "ACCEPTED" };
            accepted.push(item.operationId);
          } else if (row) {
            await db
              .update(offlineDrafts)
              .set({ version: row.version + 1, deletedAt: new Date(), updatedAt: new Date() })
              .where(eq(offlineDrafts.id, row.id));
            result = { code: "ACCEPTED" };
            accepted.push(item.operationId);
          } else if (item.baseVersion === 0) {
            await db.insert(offlineDrafts).values({
              userId: ctx.user.id,
              entityId: item.entityId,
              body: "",
              version: 1,
              deletedAt: new Date(),
            });
            result = { code: "ACCEPTED" };
            accepted.push(item.operationId);
          } else {
            result = { code: "VERSION_NOT_FOUND" };
            rejected.push({ operationId: item.operationId, code: "VERSION_NOT_FOUND" });
          }
        } else {
          const existing = await db
            .select()
            .from(offlineMedia)
            .where(
              and(
                eq(offlineMedia.userId, ctx.user.id),
                eq(offlineMedia.entityId, item.entityId),
              ),
            )
            .limit(1);
          const row = existing[0];

          if (row && row.version !== item.baseVersion) {
            result = { code: "CONFLICT", serverVersion: row.version, serverSnapshot: row };
            conflicts.push({ operationId: item.operationId, entityId: item.entityId, ...result });
          } else if (item.type === "media.register") {
            const payload = mediaPayload.parse(item.payload);
            assertMediaType(payload.mimeType);
            if (payload.storageKey) assertOwnedStorageKey(ctx.user.id, item.entityId, payload.storageKey);
            if (row) {
              await db
                .update(offlineMedia)
                .set({
                  name: payload.name,
                  mimeType: payload.mimeType,
                  size: payload.size,
                  storageKey: payload.storageKey ?? row.storageKey,
                  version: row.version + 1,
                  deletedAt: null,
                  updatedAt: new Date(),
                })
                .where(eq(offlineMedia.id, row.id));
            } else if (item.baseVersion === 0) {
              await db.insert(offlineMedia).values({
                userId: ctx.user.id,
                entityId: item.entityId,
                name: payload.name,
                mimeType: payload.mimeType,
                size: payload.size,
                storageKey: payload.storageKey,
              });
            } else {
              result = { code: "VERSION_NOT_FOUND" };
              rejected.push({ operationId: item.operationId, code: "VERSION_NOT_FOUND" });
              await recordOperation(db, ctx.user.id, input.deviceId, item, result, hash);
              continue;
            }
            result = { code: "ACCEPTED" };
            accepted.push(item.operationId);
          } else if (row) {
            await db
              .update(offlineMedia)
              .set({ version: row.version + 1, deletedAt: new Date(), updatedAt: new Date() })
              .where(eq(offlineMedia.id, row.id));
            result = { code: "ACCEPTED" };
            accepted.push(item.operationId);
          } else if (item.baseVersion === 0) {
            await db.insert(offlineMedia).values({
              userId: ctx.user.id,
              entityId: item.entityId,
              name: "deleted-media",
              mimeType: "application/octet-stream",
              size: 0,
              version: 1,
              deletedAt: new Date(),
            });
            result = { code: "ACCEPTED" };
            accepted.push(item.operationId);
          } else {
            result = { code: "VERSION_NOT_FOUND" };
            rejected.push({ operationId: item.operationId, code: "VERSION_NOT_FOUND" });
          }
        }
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        result = { code: "VALIDATION_ERROR" };
        rejected.push({ operationId: item.operationId, code: "VALIDATION_ERROR" });
      }

      await recordOperation(db, ctx.user.id, input.deviceId, item, result, hash);
    }

    return {
      accepted,
      alreadyApplied,
      conflicts,
      rejected,
      nextCursor: new Date().toISOString(),
    };
  }),

  pull: protectedProcedure.input(pullInput).query(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) databaseUnavailable();
    const since = input.cursor ? new Date(input.cursor) : new Date(0);
    const watermark = new Date();
    const [drafts, media] = await Promise.all([
      db
        .select()
        .from(offlineDrafts)
        .where(
          and(
            eq(offlineDrafts.userId, ctx.user.id),
            gt(offlineDrafts.updatedAt, since),
            lte(offlineDrafts.updatedAt, watermark),
          ),
        ),
      db
        .select()
        .from(offlineMedia)
        .where(
          and(
            eq(offlineMedia.userId, ctx.user.id),
            gt(offlineMedia.updatedAt, since),
            lte(offlineMedia.updatedAt, watermark),
          ),
        ),
    ]);

    await db
      .insert(syncCursors)
      .values({ userId: ctx.user.id, deviceId: input.deviceId, cursor: watermark.toISOString() })
      .onConflictDoUpdate({
        target: [syncCursors.userId, syncCursors.deviceId],
        set: { cursor: watermark.toISOString(), updatedAt: watermark },
      });

    return { drafts, media, nextCursor: watermark.toISOString() };
  }),

  prepareMediaUpload: protectedProcedure
    .input(mediaUploadInput)
    .mutation(async ({ input, ctx }) => {
      assertMediaType(input.mimeType);
      const keyPrefix = `users/${ctx.user.id}/media/${input.entityId}/${input.name}`;
      try {
        return await storagePrepareUpload(keyPrefix, input.mimeType);
      } catch {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Media storage is not configured",
        });
      }
    }),

  completeMediaUpload: protectedProcedure
    .input(
      mediaUploadInput.extend({
        baseVersion: z.number().int().nonnegative(),
        storageKey: z.string().min(1).max(1000),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      assertMediaType(input.mimeType);
      assertOwnedStorageKey(ctx.user.id, input.entityId, input.storageKey);
      const signedUrl = await storageGetSignedUrl(input.storageKey);
      const response = await fetch(signedUrl, { method: "HEAD" });
      if (!response.ok || Number(response.headers.get("content-length")) !== input.size) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Uploaded media could not be verified" });
      }

      const db = await getDb();
      if (!db) databaseUnavailable();
      const existing = await db
        .select()
        .from(offlineMedia)
        .where(
          and(
            eq(offlineMedia.userId, ctx.user.id),
            eq(offlineMedia.entityId, input.entityId),
          ),
        )
        .limit(1);
      const row = existing[0];
      if (row && row.version !== input.baseVersion) {
        throw new TRPCError({ code: "CONFLICT", message: "Media version conflict" });
      }

      if (row) {
        await db
          .update(offlineMedia)
          .set({
            name: input.name,
            mimeType: input.mimeType,
            size: input.size,
            storageKey: input.storageKey,
            version: row.version + 1,
            deletedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(offlineMedia.id, row.id));
      } else if (input.baseVersion === 0) {
        await db.insert(offlineMedia).values({
          userId: ctx.user.id,
          entityId: input.entityId,
          name: input.name,
          mimeType: input.mimeType,
          size: input.size,
          storageKey: input.storageKey,
        });
      } else {
        throw new TRPCError({ code: "CONFLICT", message: "Media version not found" });
      }

      return { accepted: true, entityId: input.entityId };
    }),
});

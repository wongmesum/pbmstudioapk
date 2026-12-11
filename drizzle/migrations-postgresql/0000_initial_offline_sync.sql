-- REVIEW-ONLY DRAFT
-- Target: PostgreSQL 14+
-- This file is not wired into the existing MySQL migration journal and must not
-- be executed against production until the PostgreSQL cutover is approved.

CREATE TYPE "user_role" AS ENUM ('user', 'admin');

CREATE TABLE "users" (
  "id" serial PRIMARY KEY,
  "openId" varchar(64) NOT NULL,
  "name" text,
  "email" varchar(320),
  "loginMethod" varchar(64),
  "role" "user_role" NOT NULL DEFAULT 'user',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "lastSignedIn" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "users_open_id_unique" UNIQUE ("openId")
);

CREATE TABLE "offline_drafts" (
  "id" serial PRIMARY KEY,
  "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "entityId" varchar(128) NOT NULL,
  "title" text,
  "body" text NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "deletedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "offline_drafts_user_entity_unique" UNIQUE ("userId", "entityId")
);

CREATE INDEX "offline_drafts_user_updated_idx"
  ON "offline_drafts" ("userId", "updatedAt");
CREATE INDEX "offline_drafts_user_deleted_idx"
  ON "offline_drafts" ("userId", "deletedAt");

CREATE TABLE "offline_media" (
  "id" serial PRIMARY KEY,
  "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "entityId" varchar(128) NOT NULL,
  "name" text NOT NULL,
  "mimeType" varchar(255) NOT NULL,
  "size" bigint NOT NULL,
  "storageKey" text,
  "version" integer NOT NULL DEFAULT 1,
  "deletedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "offline_media_user_entity_unique" UNIQUE ("userId", "entityId"),
  CONSTRAINT "offline_media_size_nonnegative" CHECK ("size" >= 0)
);

CREATE INDEX "offline_media_user_updated_idx"
  ON "offline_media" ("userId", "updatedAt");
CREATE INDEX "offline_media_user_deleted_idx"
  ON "offline_media" ("userId", "deletedAt");

CREATE TABLE "sync_operations" (
  "id" serial PRIMARY KEY,
  "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "operationId" varchar(255) NOT NULL,
  "deviceId" varchar(128) NOT NULL,
  "type" varchar(64) NOT NULL,
  "entityId" varchar(128) NOT NULL,
  "payload" jsonb NOT NULL,
  "requestHash" varchar(128) NOT NULL,
  "result" jsonb NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "sync_operations_user_operation_unique" UNIQUE ("userId", "operationId"),
  CONSTRAINT "sync_operations_type_check" CHECK (
    "type" IN ('draft.upsert', 'draft.delete', 'media.register', 'media.delete')
  )
);

CREATE INDEX "sync_operations_user_created_idx"
  ON "sync_operations" ("userId", "createdAt");

CREATE TABLE "sync_cursors" (
  "id" serial PRIMARY KEY,
  "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "deviceId" varchar(128) NOT NULL,
  "cursor" text NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "sync_cursors_user_device_unique" UNIQUE ("userId", "deviceId")
);

-- Tombstones are retained rows: delete operations set deletedAt and increment
-- version instead of physically deleting drafts or media. A separate retention
-- job requires an approved cursor/retention policy before purging old tombstones.

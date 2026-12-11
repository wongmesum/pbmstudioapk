import {
  bigint,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

const timestampConfig = { withTimezone: true, mode: "date" } as const;

export const userRole = pgEnum("user_role", ["user", "admin"]);

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    openId: varchar("openId", { length: 64 }).notNull(),
    name: text("name"),
    email: varchar("email", { length: 320 }),
    loginMethod: varchar("loginMethod", { length: 64 }),
    role: userRole("role").default("user").notNull(),
    createdAt: timestamp("createdAt", timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp("updatedAt", timestampConfig).defaultNow().notNull(),
    lastSignedIn: timestamp("lastSignedIn", timestampConfig).defaultNow().notNull(),
  },
  (table) => ({
    openIdUnique: uniqueIndex("users_open_id_unique").on(table.openId),
  }),
);

export const offlineDrafts = pgTable(
  "offline_drafts",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityId: varchar("entityId", { length: 128 }).notNull(),
    title: text("title"),
    body: text("body").notNull(),
    version: integer("version").default(1).notNull(),
    deletedAt: timestamp("deletedAt", timestampConfig),
    createdAt: timestamp("createdAt", timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp("updatedAt", timestampConfig).defaultNow().notNull(),
  },
  (table) => ({
    ownerEntityUnique: uniqueIndex("offline_drafts_user_entity_unique").on(
      table.userId,
      table.entityId,
    ),
    ownerUpdatedIndex: index("offline_drafts_user_updated_idx").on(
      table.userId,
      table.updatedAt,
    ),
    ownerDeletedIndex: index("offline_drafts_user_deleted_idx").on(
      table.userId,
      table.deletedAt,
    ),
  }),
);

export const offlineMedia = pgTable(
  "offline_media",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityId: varchar("entityId", { length: 128 }).notNull(),
    name: text("name").notNull(),
    mimeType: varchar("mimeType", { length: 255 }).notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    storageKey: text("storageKey"),
    version: integer("version").default(1).notNull(),
    deletedAt: timestamp("deletedAt", timestampConfig),
    createdAt: timestamp("createdAt", timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp("updatedAt", timestampConfig).defaultNow().notNull(),
  },
  (table) => ({
    ownerEntityUnique: uniqueIndex("offline_media_user_entity_unique").on(
      table.userId,
      table.entityId,
    ),
    ownerUpdatedIndex: index("offline_media_user_updated_idx").on(
      table.userId,
      table.updatedAt,
    ),
    ownerDeletedIndex: index("offline_media_user_deleted_idx").on(
      table.userId,
      table.deletedAt,
    ),
  }),
);

export const syncOperations = pgTable(
  "sync_operations",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    operationId: varchar("operationId", { length: 255 }).notNull(),
    deviceId: varchar("deviceId", { length: 128 }).notNull(),
    type: varchar("type", { length: 64 }).notNull(),
    entityId: varchar("entityId", { length: 128 }).notNull(),
    payload: jsonb("payload").notNull(),
    requestHash: varchar("requestHash", { length: 128 }).notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("createdAt", timestampConfig).defaultNow().notNull(),
  },
  (table) => ({
    ownerOperationUnique: uniqueIndex("sync_operations_user_operation_unique").on(
      table.userId,
      table.operationId,
    ),
    ownerCreatedIndex: index("sync_operations_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  }),
);

export const syncCursors = pgTable(
  "sync_cursors",
  {
    id: serial("id").primaryKey(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deviceId: varchar("deviceId", { length: 128 }).notNull(),
    cursor: text("cursor").notNull(),
    updatedAt: timestamp("updatedAt", timestampConfig).defaultNow().notNull(),
  },
  (table) => ({
    ownerDeviceUnique: uniqueIndex("sync_cursors_user_device_unique").on(
      table.userId,
      table.deviceId,
    ),
  }),
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type OfflineDraft = typeof offlineDrafts.$inferSelect;
export type OfflineMedia = typeof offlineMedia.$inferSelect;
export type SyncOperation = typeof syncOperations.$inferSelect;
export type SyncCursor = typeof syncCursors.$inferSelect;

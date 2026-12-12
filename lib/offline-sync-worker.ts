import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import {
  acknowledgeOfflineOperations,
  getOfflineDeviceId,
  readOfflineQueue,
  type OfflineOperation,
} from "./offline-sync";
import { getApiBaseUrl } from "@/constants/oauth";
import * as Auth from "./_core/auth";
import type { createTRPCClient } from "./trpc";

const MEDIA_KEY = "studio.bangalimin.offline-media.v1";
const DRAFTS_KEY = "studio.bangalimin.offline-drafts.v1";
const CURSOR_KEY = "studio.bangalimin.offline-sync-cursor.v1";
const MEDIA_DIR = `${FileSystem.documentDirectory ?? ""}offline-media/`;

type SyncClient = ReturnType<typeof createTRPCClient>;
type LocalMedia = {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  uri: string;
  importedAt: string;
  version?: number;
};
type LocalDraft = {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
  version?: number;
};
type ServerOperation = {
  operationId: string;
  type: OfflineOperation["type"];
  entityId: string;
  baseVersion: number;
  payload: Record<string, string | number | undefined>;
  createdAt: string;
};

type RemoteMedia = {
  entityId: string;
  name: string;
  mimeType: string;
  size: number;
  storageKey: string | null;
  version: number;
  deletedAt: Date | null;
  updatedAt: Date;
};

let running: Promise<SyncResult> | null = null;

export type SyncResult = {
  attempted: boolean;
  acknowledged: number;
  pulledDrafts?: number;
  pulledMedia?: number;
  remaining: number;
  error?: string;
};

function parseMedia(value: string | null): LocalMedia[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is LocalMedia => {
      if (!item || typeof item !== "object") return false;
      const media = item as Partial<LocalMedia>;
      return (
        typeof media.id === "string" &&
        typeof media.name === "string" &&
        typeof media.mimeType === "string" &&
        typeof media.uri === "string"
      );
    });
  } catch {
    return [];
  }
}

function parseDrafts(value: string | null): LocalDraft[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is LocalDraft => {
      if (!item || typeof item !== "object") return false;
      const draft = item as Partial<LocalDraft>;
      return (
        typeof draft.id === "string" &&
        typeof draft.title === "string" &&
        typeof draft.body === "string" &&
        typeof draft.updatedAt === "string"
      );
    });
  } catch {
    return [];
  }
}

async function readLocalMedia(): Promise<LocalMedia[]> {
  return parseMedia(await AsyncStorage.getItem(MEDIA_KEY));
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "media";
}

function storageUrl(storageKey: string): string {
  const path = storageKey.split("/").map(encodeURIComponent).join("/");
  return `${getApiBaseUrl()}/manus-storage/${path}`;
}

async function applyPulledDrafts(
  drafts: Array<{
    entityId: string;
    title: string | null;
    body: string;
    version: number;
    updatedAt: Date;
    deletedAt: Date | null;
  }>,
): Promise<void> {
  const existing = parseDrafts(await AsyncStorage.getItem(DRAFTS_KEY));
  const byId = new Map(existing.map((draft) => [draft.id, draft]));
  for (const draft of drafts) {
    if (draft.deletedAt) {
      byId.delete(draft.entityId);
      continue;
    }
    byId.set(draft.entityId, {
      id: draft.entityId,
      title: draft.title ?? "Draft tanpa judul",
      body: draft.body,
      updatedAt: draft.updatedAt.toISOString(),
      version: draft.version,
    });
  }
  await AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify([...byId.values()]));
}

async function applyPulledMedia(media: RemoteMedia[]): Promise<void> {
  const existing = await readLocalMedia();
  const byId = new Map(existing.map((item) => [item.id, item]));
  for (const remote of media) {
    const current = byId.get(remote.entityId);
    if (remote.deletedAt) {
      if (current) await FileSystem.deleteAsync(current.uri, { idempotent: true });
      byId.delete(remote.entityId);
      continue;
    }
    if (!remote.storageKey || (current?.version ?? 0) >= remote.version) continue;
    if (!FileSystem.documentDirectory) throw new Error("Local media storage is unavailable");
    await FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true });
    if (current) await FileSystem.deleteAsync(current.uri, { idempotent: true });
    const destination = `${MEDIA_DIR}${remote.entityId}-${safeName(remote.name)}`;
    const token = await Auth.getSessionToken();
    const download = await FileSystem.downloadAsync(storageUrl(remote.storageKey), destination, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (download.status < 200 || download.status >= 300) {
      throw new Error(`Media download failed (${download.status})`);
    }
    byId.set(remote.entityId, {
      id: remote.entityId,
      name: remote.name,
      mimeType: remote.mimeType,
      size: remote.size,
      uri: destination,
      importedAt: remote.updatedAt.toISOString(),
      version: remote.version,
    });
  }
  await AsyncStorage.setItem(MEDIA_KEY, JSON.stringify([...byId.values()]));
}

async function updateLocalVersions(
  operations: ServerOperation[],
  acknowledgedIds: string[],
): Promise<void> {
  const acknowledged = new Set(acknowledgedIds);
  const updates = operations.filter((operation) => acknowledged.has(operation.operationId));
  if (updates.length === 0) return;

  const drafts = parseDrafts(await AsyncStorage.getItem(DRAFTS_KEY));
  const media = await readLocalMedia();
  for (const update of updates) {
    const nextVersion = update.baseVersion + 1;
    if (update.entityId && update.type.startsWith("draft.")) {
      const local = drafts.find((item) => item.id === update.entityId);
      if (local) local.version = nextVersion;
    }
    if (update.entityId && update.type.startsWith("media.")) {
      const local = media.find((item) => item.id === update.entityId);
      if (local) local.version = nextVersion;
    }
  }
  await AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  await AsyncStorage.setItem(MEDIA_KEY, JSON.stringify(media));
}

async function prepareMediaOperation(
  client: SyncClient,
  operation: OfflineOperation,
  localMedia: LocalMedia[],
): Promise<ServerOperation> {
  const media = localMedia.find((item) => item.id === operation.payload.mediaId);
  if (!media || !media.size) throw new Error("Local media is unavailable for upload");

  const prepared = await client.sync.prepareMediaUpload.mutate({
    entityId: media.id,
    name: media.name,
    mimeType: media.mimeType,
    size: media.size,
  });
  const upload = await FileSystem.uploadAsync(prepared.uploadUrl, media.uri, {
    httpMethod: "PUT",
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { "Content-Type": media.mimeType },
  });
  if (upload.status < 200 || upload.status >= 300) {
    throw new Error(`Media upload failed (${upload.status})`);
  }

  return {
    operationId: operation.operationId,
    type: "media.register",
    entityId: media.id,
    baseVersion: typeof operation.payload.baseVersion === "number" ? operation.payload.baseVersion : 0,
    payload: {
      name: media.name,
      mimeType: media.mimeType,
      size: media.size,
      storageKey: prepared.key,
    },
    createdAt: operation.createdAt,
  };
}

async function mapOperation(
  client: SyncClient,
  operation: OfflineOperation,
  localMedia: LocalMedia[],
): Promise<ServerOperation> {
  const entityId = String(operation.payload.draftId ?? operation.payload.mediaId ?? "");
  if (!entityId) throw new Error("Offline operation has no entity id");
  if (operation.type === "media.register") {
    return prepareMediaOperation(client, operation, localMedia);
  }

  const payload = { ...operation.payload };
  const baseVersion = typeof payload.baseVersion === "number" ? payload.baseVersion : 0;
  delete payload.draftId;
  delete payload.mediaId;
  delete payload.importedAt;
  delete payload.baseVersion;
  return {
    operationId: operation.operationId,
    type: operation.type,
    entityId,
    baseVersion,
    payload,
    createdAt: operation.createdAt,
  };
}

async function runSync(client: SyncClient): Promise<SyncResult> {
  const queue = await readOfflineQueue();
  const deviceId = await getOfflineDeviceId();
  const cursor = await AsyncStorage.getItem(CURSOR_KEY);
  const localMedia = await readLocalMedia();
  const operations: ServerOperation[] = [];
  for (const operation of queue) {
    operations.push(await mapOperation(client, operation, localMedia));
  }

  let acknowledgedIds: string[] = [];
  if (operations.length > 0) {
    const pushed = await client.sync.push.mutate({ deviceId, cursor, operations });
    acknowledgedIds = [...pushed.accepted, ...pushed.alreadyApplied];
    await acknowledgeOfflineOperations(acknowledgedIds);
    await updateLocalVersions(operations, acknowledgedIds);
  }

  const pulled = await client.sync.pull.query({ deviceId, cursor });
  await applyPulledDrafts(pulled.drafts);
  await applyPulledMedia(pulled.media as RemoteMedia[]);
  await AsyncStorage.setItem(CURSOR_KEY, pulled.nextCursor);
  const remaining = await readOfflineQueue();
  return {
    attempted: true,
    acknowledged: acknowledgedIds.length,
    pulledDrafts: pulled.drafts.length,
    pulledMedia: pulled.media.length,
    remaining: remaining.length,
  };
}

export function syncOfflineQueue(client: SyncClient): Promise<SyncResult> {
  if (!running) {
    running = runSync(client).catch((error) => ({
      attempted: true,
      acknowledged: 0,
      remaining: 0,
      error: error instanceof Error ? error.message : "Sync failed",
    }));
    running.finally(() => {
      running = null;
    });
  }
  return running;
}

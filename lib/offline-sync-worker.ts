import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import {
  acknowledgeOfflineOperations,
  getOfflineDeviceId,
  readOfflineQueue,
  type OfflineOperation,
} from "./offline-sync";
import type { createTRPCClient } from "./trpc";

const MEDIA_KEY = "studio.bangalimin.offline-media.v1";
const DRAFTS_KEY = "studio.bangalimin.offline-drafts.v1";
const CURSOR_KEY = "studio.bangalimin.offline-sync-cursor.v1";

type SyncClient = ReturnType<typeof createTRPCClient>;
type LocalMedia = {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  uri: string;
  importedAt: string;
};
type LocalDraft = {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
};

let running: Promise<SyncResult> | null = null;

export type SyncResult = {
  attempted: boolean;
  acknowledged: number;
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

async function readLocalMedia(): Promise<LocalMedia[]> {
  return parseMedia(await AsyncStorage.getItem(MEDIA_KEY));
}

async function applyPulledDrafts(
  drafts: Array<{
    entityId: string;
    title: string | null;
    body: string;
    updatedAt: Date;
    deletedAt: Date | null;
  }>,
): Promise<void> {
  const raw = await AsyncStorage.getItem(DRAFTS_KEY);
  const existing = raw ? (JSON.parse(raw) as LocalDraft[]) : [];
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
    });
  }
  await AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify([...byId.values()]));
}

async function prepareMediaOperation(
  client: SyncClient,
  operation: OfflineOperation,
  localMedia: LocalMedia[],
) {
  const media = localMedia.find((item) => item.id === operation.payload.mediaId);
  if (!media || !media.size) {
    throw new Error("Local media is unavailable for upload");
  }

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
    type: "media.register" as const,
    entityId: media.id,
    baseVersion: 0,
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
) {
  const entityId = String(operation.payload.draftId ?? operation.payload.mediaId ?? "");
  if (!entityId) throw new Error("Offline operation has no entity id");

  if (operation.type === "media.register") {
    return prepareMediaOperation(client, operation, localMedia);
  }

  const payload = { ...operation.payload };
  delete payload.draftId;
  delete payload.mediaId;
  delete payload.importedAt;
  return {
    operationId: operation.operationId,
    type: operation.type,
    entityId,
    baseVersion: 0,
    payload,
    createdAt: operation.createdAt,
  };
}

async function runSync(client: SyncClient): Promise<SyncResult> {
  const queue = await readOfflineQueue();
  if (queue.length === 0) return { attempted: false, acknowledged: 0, remaining: 0 };

  const deviceId = await getOfflineDeviceId();
  const cursor = await AsyncStorage.getItem(CURSOR_KEY);
  const localMedia = await readLocalMedia();
  const operations = [];
  for (const operation of queue) {
    operations.push(await mapOperation(client, operation, localMedia));
  }

  const pushed = await client.sync.push.mutate({ deviceId, cursor, operations });
  const acknowledgedIds = [...pushed.accepted, ...pushed.alreadyApplied];
  await acknowledgeOfflineOperations(acknowledgedIds);
  const pulled = await client.sync.pull.query({ deviceId, cursor });
  await applyPulledDrafts(pulled.drafts);
  await AsyncStorage.setItem(CURSOR_KEY, pulled.nextCursor);
  const remaining = await readOfflineQueue();
  return {
    attempted: true,
    acknowledged: acknowledgedIds.length,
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

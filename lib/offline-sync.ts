import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  compactOfflineQueue,
  type SyncOperationKind,
  type SyncOperationRecord,
} from "./offline-sync-policy";

const QUEUE_KEY = "studio.bangalimin.offline-sync-queue.v1";
const DEVICE_KEY = "studio.bangalimin.offline-sync-device-id.v1";
const MAX_QUEUE_ITEMS = 500;

export type OfflineOperationType = SyncOperationKind;

export type OfflineOperation = SyncOperationRecord;

function parseQueue(value: string | null): OfflineOperation[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is OfflineOperation => {
      if (!item || typeof item !== "object") return false;
      const operation = item as Partial<OfflineOperation>;
      return (
        typeof operation.operationId === "string" &&
        typeof operation.type === "string" &&
        typeof operation.payload === "object" &&
        typeof operation.createdAt === "string" &&
        operation.status === "pending"
      );
    });
  } catch {
    return [];
  }
}

export async function readOfflineQueue(): Promise<OfflineOperation[]> {
  return parseQueue(await AsyncStorage.getItem(QUEUE_KEY));
}

export async function countOfflineQueue(): Promise<number> {
  return (await readOfflineQueue()).length;
}

export async function getOfflineDeviceId(): Promise<string> {
  const existing = await AsyncStorage.getItem(DEVICE_KEY);
  if (existing) return existing;
  const deviceId = `android-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await AsyncStorage.setItem(DEVICE_KEY, deviceId);
  return deviceId;
}

export async function acknowledgeOfflineOperations(operationIds: string[]): Promise<void> {
  if (operationIds.length === 0) return;
  const acknowledged = new Set(operationIds);
  const remaining = (await readOfflineQueue()).filter(
    (operation) => !acknowledged.has(operation.operationId),
  );
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(remaining.slice(-MAX_QUEUE_ITEMS)));
}

export async function enqueueOfflineOperation(
  type: OfflineOperationType,
  payload: OfflineOperation["payload"],
): Promise<OfflineOperation> {
  const operation: OfflineOperation = {
    operationId: `${type}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    type,
    payload,
    createdAt: new Date().toISOString(),
    status: "pending",
  };
  const queue = await readOfflineQueue();
  const compacted = compactOfflineQueue([...queue, operation]);
  await AsyncStorage.setItem(
    QUEUE_KEY,
    JSON.stringify(compacted.slice(-MAX_QUEUE_ITEMS)),
  );
  return operation;
}

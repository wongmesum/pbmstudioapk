import AsyncStorage from "@react-native-async-storage/async-storage";

const QUEUE_KEY = "studio.bangalimin.offline-sync-queue.v1";
const MAX_QUEUE_ITEMS = 500;

export type OfflineOperationType =
  | "draft.upsert"
  | "draft.delete"
  | "media.register"
  | "media.delete";

export type OfflineOperation = {
  operationId: string;
  type: OfflineOperationType;
  payload: Record<string, string | number | undefined>;
  createdAt: string;
  status: "pending";
};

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
  await AsyncStorage.setItem(
    QUEUE_KEY,
    JSON.stringify([...queue, operation].slice(-MAX_QUEUE_ITEMS)),
  );
  return operation;
}

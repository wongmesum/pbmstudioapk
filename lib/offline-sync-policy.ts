export type SyncOperationKind =
  | "draft.upsert"
  | "draft.delete"
  | "media.register"
  | "media.delete";

export type SyncOperationRecord = {
  operationId: string;
  type: SyncOperationKind;
  payload: Record<string, string | number | undefined>;
  createdAt: string;
  status: "pending";
};

function logicalKey(operation: SyncOperationRecord): string | null {
  const id = operation.payload.draftId ?? operation.payload.mediaId;
  return typeof id === "string" && id.length > 0
    ? `${operation.type.startsWith("draft.") ? "draft" : "media"}:${id}`
    : null;
}

/**
 * Keep the latest pending operation for each local entity. This is local queue
 * hygiene only; the server must still deduplicate by operationId after sync is added.
 */
export function compactOfflineQueue(
  operations: SyncOperationRecord[],
): SyncOperationRecord[] {
  const result: SyncOperationRecord[] = [];
  const positions = new Map<string, number>();

  for (const operation of operations) {
    const key = logicalKey(operation);
    if (!key) {
      result.push(operation);
      continue;
    }
    const previous = positions.get(key);
    if (previous === undefined) {
      positions.set(key, result.length);
      result.push(operation);
    } else {
      result[previous] = operation;
    }
  }
  return result;
}

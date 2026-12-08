import { describe, expect, it } from "vitest";
import {
  compactOfflineQueue,
  type SyncOperationRecord,
} from "../lib/offline-sync-policy";

function operation(
  type: SyncOperationRecord["type"],
  payload: SyncOperationRecord["payload"],
  operationId: string,
): SyncOperationRecord {
  return {
    type,
    payload,
    operationId,
    createdAt: `2026-12-08T00:00:0${operationId.length}Z`,
    status: "pending",
  };
}

describe("offline sync queue policy", () => {
  it("keeps only the latest operation for one draft", () => {
    const compacted = compactOfflineQueue([
      operation("draft.upsert", { draftId: "draft-1", body: "old" }, "one"),
      operation("draft.upsert", { draftId: "draft-1", body: "new" }, "two"),
    ]);

    expect(compacted).toHaveLength(1);
    expect(compacted[0]).toMatchObject({
      operationId: "two",
      type: "draft.upsert",
      payload: { body: "new" },
    });
  });

  it("lets a delete supersede an earlier update and an update supersede a delete", () => {
    const compacted = compactOfflineQueue([
      operation("draft.upsert", { draftId: "draft-1", body: "text" }, "one"),
      operation("draft.delete", { draftId: "draft-1" }, "two"),
      operation("draft.upsert", { draftId: "draft-1", body: "restored" }, "three"),
    ]);

    expect(compacted).toHaveLength(1);
    expect(compacted[0]?.operationId).toBe("three");
  });

  it("compacts media independently from drafts and preserves unrelated items", () => {
    const compacted = compactOfflineQueue([
      operation("draft.upsert", { draftId: "draft-1", body: "text" }, "draft"),
      operation("media.register", { mediaId: "media-1", name: "a.mp3" }, "media-old"),
      operation("media.delete", { mediaId: "media-1" }, "media-new"),
      operation("draft.delete", { draftId: "draft-2" }, "other-draft"),
    ]);

    expect(compacted.map((item) => item.operationId)).toEqual([
      "draft",
      "media-new",
      "other-draft",
    ]);
  });

  it("does not merge operations without an entity id", () => {
    const first = operation("draft.upsert", { body: "one" }, "one");
    const second = operation("draft.upsert", { body: "two" }, "two");

    expect(compactOfflineQueue([first, second])).toEqual([first, second]);
  });
});

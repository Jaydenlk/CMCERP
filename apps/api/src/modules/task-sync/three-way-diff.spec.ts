import type { TaskSyncProtocolFields } from "./task-sync-normalizer";
import { diffTaskSyncFields } from "./three-way-diff";

const MEMBER_A = "11111111-1111-4111-8111-111111111111";

const baseline: TaskSyncProtocolFields = {
  title: "校庆拍摄",
  deliverableDeadline: "2026-07-20T12:00:00.000Z",
  priority: "high",
  status: "pending_dispatch",
  assigneeMemberId: MEMBER_A,
  documentBody: "拍摄说明",
};

const erpBaseline = {
  title: baseline.title,
  deliverableDeadline: baseline.deliverableDeadline,
  priority: baseline.priority,
  status: baseline.status,
  assigneeMemberId: baseline.assigneeMemberId,
} as const;

const documentBaseline = {
  title: baseline.title,
  documentBody: baseline.documentBody,
} as const;

const bitableBaseline = {
  title: baseline.title,
  deliverableDeadline: baseline.deliverableDeadline,
  priority: baseline.priority,
  status: baseline.status,
  assigneeMemberId: baseline.assigneeMemberId,
} as const;

describe("TaskSync common-ancestor diff", () => {
  it("returns no outcomes when every observed value equals the baseline", () => {
    expect(
      diffTaskSyncFields({
        baseline,
        erp: erpBaseline,
        document: documentBaseline,
        bitable: bitableBaseline,
      }),
    ).toEqual({ changes: [] });
  });

  it("accepts a single Bitable change to an editable structured field", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: erpBaseline,
      document: documentBaseline,
      bitable: { ...bitableBaseline, priority: "urgent" },
    });

    expect(result.changes).toEqual([
      {
        kind: "accepted",
        field: "priority",
        source: "bitable",
        value: "urgent",
      },
    ]);
  });

  it("accepts ERP-owned title changes and Docx-owned body changes", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: { ...erpBaseline, title: "更新后的校庆拍摄" },
      document: { ...documentBaseline, documentBody: "更新后的拍摄说明" },
      bitable: bitableBaseline,
    });

    expect(result.changes).toEqual([
      {
        kind: "accepted",
        field: "title",
        source: "erp",
        value: "更新后的校庆拍摄",
      },
      {
        kind: "accepted",
        field: "documentBody",
        source: "document",
        value: "更新后的拍摄说明",
      },
    ]);
  });

  it("naturally converges when multiple sources changed to the same value", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: { ...erpBaseline, priority: "urgent" },
      document: documentBaseline,
      bitable: { ...bitableBaseline, priority: "urgent" },
    });

    expect(result.changes).toEqual([
      {
        kind: "converged",
        field: "priority",
        sources: ["erp", "bitable"],
        value: "urgent",
      },
    ]);
  });

  it("rejects a read-only Bitable title edit without changing the baseline", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: erpBaseline,
      document: documentBaseline,
      bitable: { ...bitableBaseline, title: "绕过 ERP 的标题" },
    });

    expect(result.changes).toEqual([
      {
        kind: "rejected",
        field: "title",
        sources: ["bitable"],
        reason: "source_not_editable",
        values: {
          baseline: "校庆拍摄",
          erp: "校庆拍摄",
          document: "校庆拍摄",
          bitable: "绕过 ERP 的标题",
        },
      },
    ]);
  });

  it("rejects matching changes when every changed source is read-only", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: erpBaseline,
      document: { ...documentBaseline, title: "共同绕过" },
      bitable: { ...bitableBaseline, title: "共同绕过" },
    });

    expect(result.changes[0]).toEqual(
      expect.objectContaining({
        kind: "rejected",
        field: "title",
        sources: ["document", "bitable"],
      }),
    );
  });

  it("freezes a field when ERP and Bitable changed it to different values", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: { ...erpBaseline, priority: "medium" },
      document: documentBaseline,
      bitable: { ...bitableBaseline, priority: "urgent" },
    });

    expect(result.changes).toEqual([
      {
        kind: "conflict",
        field: "priority",
        sources: ["erp", "bitable"],
        values: {
          baseline: "high",
          erp: "medium",
          bitable: "urgent",
        },
      },
    ]);
  });

  it("does not treat a missing observation as an explicit null", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: {
        title: erpBaseline.title,
        deliverableDeadline: erpBaseline.deliverableDeadline,
        priority: erpBaseline.priority,
        status: erpBaseline.status,
      },
      document: documentBaseline,
      bitable: { ...bitableBaseline, assigneeMemberId: null },
    });

    expect(result.changes).toEqual([
      {
        kind: "accepted",
        field: "assigneeMemberId",
        source: "bitable",
        value: null,
      },
    ]);
  });

  it("emits outcomes in protocol field order", () => {
    const result = diffTaskSyncFields({
      baseline,
      erp: {
        ...erpBaseline,
        title: "新标题",
        deliverableDeadline: "2026-07-21T12:00:00.000Z",
        priority: "urgent",
      },
      document: documentBaseline,
      bitable: bitableBaseline,
    });

    expect(result.changes.map((change) => change.field)).toEqual([
      "title",
      "deliverableDeadline",
      "priority",
    ]);
  });
});

import {
  fingerprintTaskSyncFields,
  normalizeTaskSyncFields,
} from "./task-sync-normalizer";

describe("TaskSync normalizer", () => {
  it("normalizes the closed synchronization protocol deterministically", () => {
    expect(
      normalizeTaskSyncFields({
        title: "  拍摄\u00a0 任务  ",
        deliverableDeadline: "2026-07-13T08:00:00+08:00",
        priority: "high",
        status: "pending_dispatch",
        assigneeMemberId: null,
        documentBody: "第一行  \r\n第二行\r\n\r\n",
      }),
    ).toEqual({
      schemaVersion: 1,
      fields: {
        title: "拍摄 任务",
        deliverableDeadline: "2026-07-13T00:00:00.000Z",
        priority: "high",
        status: "pending_dispatch",
        assigneeMemberId: null,
        documentBody: "第一行\n第二行",
      },
    });
  });

  it("preserves missing fields while distinguishing an explicit null", () => {
    expect(normalizeTaskSyncFields({ assigneeMemberId: null })).toEqual({
      schemaVersion: 1,
      fields: { assigneeMemberId: null },
    });
    expect(normalizeTaskSyncFields({})).toEqual({ schemaVersion: 1, fields: {} });
  });

  it.each([
    [{ title: "   " }, "title"],
    [{ deliverableDeadline: "not-a-date" }, "deliverableDeadline"],
    [{ priority: "critical" }, "priority"],
    [{ status: "done" }, "status"],
    [{ assigneeMemberId: "   " }, "assigneeMemberId"],
    [{ labels: ["活动"] }, "unknown field"],
    [{ deliverableDeadline: Number.POSITIVE_INFINITY }, "deliverableDeadline"],
  ] as const)("rejects invalid protocol input %p", (input, expectedMessage) => {
    expect(() => normalizeTaskSyncFields(input)).toThrow(expectedMessage);
  });

  it("produces the same fingerprint for equivalent key order and newline forms", () => {
    const first = normalizeTaskSyncFields({
      title: "任务 A",
      documentBody: "一\r\n二  \r\n",
      priority: "urgent",
    });
    const second = normalizeTaskSyncFields({
      priority: "urgent",
      documentBody: "一\n二",
      title: "任务 A",
    });

    expect(fingerprintTaskSyncFields(first)).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintTaskSyncFields(first)).toBe(fingerprintTaskSyncFields(second));
  });

  it("changes the fingerprint when a protocol value changes", () => {
    const baseline = normalizeTaskSyncFields({ priority: "high" });
    const changed = normalizeTaskSyncFields({ priority: "urgent" });

    expect(fingerprintTaskSyncFields(baseline)).not.toBe(
      fingerprintTaskSyncFields(changed),
    );
  });
});

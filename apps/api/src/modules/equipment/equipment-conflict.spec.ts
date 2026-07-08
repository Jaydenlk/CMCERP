// `conflict-detector.spec.ts` — 《任务卡》T18 step4/危险区验证，覆盖
// 《架构》§5 危险区不变量："同一时段同一设备不可重复借出，冲突检测必须在
// 借用申请提交前触发，不得等到审批阶段才发现"。
//
// 用例：同时段重叠拒绝1条+不同时段不冲突1条+边界时间点相邻不重叠1条（卡片
// 登记至少3条，本文件另加若干补充场景：不同 status 的既有记录是否纳入
// 冲突判断、跨设备不冲突）。
import { detectBorrowConflict } from "./conflict-detector";
import type { BorrowRecordStatus } from "./entities/borrow-record.entity";

interface ExistingRecordFixture {
  id: string;
  equipmentId: string;
  requestedStartAt: Date;
  requestedEndAt: Date;
  status: BorrowRecordStatus;
}

function makeExisting(overrides: Partial<ExistingRecordFixture> = {}): ExistingRecordFixture {
  return {
    id: "existing-1",
    equipmentId: "equip-1",
    requestedStartAt: new Date("2026-07-10T09:00:00.000Z"),
    requestedEndAt: new Date("2026-07-10T11:00:00.000Z"),
    status: "pending_approval",
    ...overrides,
  };
}

describe("detectBorrowConflict", () => {
  it("同一设备同时段重叠（部分重叠）时判定冲突", () => {
    const existing = [
      makeExisting({
        requestedStartAt: new Date("2026-07-10T09:00:00.000Z"),
        requestedEndAt: new Date("2026-07-10T11:00:00.000Z"),
      }),
    ];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-10T10:00:00.000Z"),
      requestedEndAt: new Date("2026-07-10T12:00:00.000Z"),
    });
    expect(result.hasConflict).toBe(true);
    expect(result.conflictingRecordIds).toEqual(["existing-1"]);
  });

  it("同一设备不同时段（无重叠）不判定冲突", () => {
    const existing = [
      makeExisting({
        requestedStartAt: new Date("2026-07-10T09:00:00.000Z"),
        requestedEndAt: new Date("2026-07-10T11:00:00.000Z"),
      }),
    ];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-11T09:00:00.000Z"),
      requestedEndAt: new Date("2026-07-11T11:00:00.000Z"),
    });
    expect(result.hasConflict).toBe(false);
    expect(result.conflictingRecordIds).toEqual([]);
  });

  it("边界时间点相邻（既有记录结束时刻=新请求开始时刻）不判定冲突", () => {
    const existing = [
      makeExisting({
        requestedStartAt: new Date("2026-07-10T09:00:00.000Z"),
        requestedEndAt: new Date("2026-07-10T11:00:00.000Z"),
      }),
    ];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-10T11:00:00.000Z"),
      requestedEndAt: new Date("2026-07-10T13:00:00.000Z"),
    });
    expect(result.hasConflict).toBe(false);
    expect(result.conflictingRecordIds).toEqual([]);
  });

  it("已 rejected/returned 的既有记录不计入冲突判断（非 pending_approval/approved/picked_up）", () => {
    const existing = [
      makeExisting({ status: "rejected" }),
      makeExisting({ id: "existing-2", status: "returned" }),
    ];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-10T09:30:00.000Z"),
      requestedEndAt: new Date("2026-07-10T10:30:00.000Z"),
    });
    expect(result.hasConflict).toBe(false);
    expect(result.conflictingRecordIds).toEqual([]);
  });

  it("已 approved/picked_up 的既有记录同样计入冲突判断（不只 pending_approval）", () => {
    const existing = [makeExisting({ status: "approved" })];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-10T09:30:00.000Z"),
      requestedEndAt: new Date("2026-07-10T10:30:00.000Z"),
    });
    expect(result.hasConflict).toBe(true);
    expect(result.conflictingRecordIds).toEqual(["existing-1"]);
  });

  it("不同设备的重叠时段记录不影响本设备冲突判断", () => {
    const existing = [makeExisting({ equipmentId: "equip-OTHER" })];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-10T09:30:00.000Z"),
      requestedEndAt: new Date("2026-07-10T10:30:00.000Z"),
    });
    expect(result.hasConflict).toBe(false);
    expect(result.conflictingRecordIds).toEqual([]);
  });

  it("完全包含既有时段（新请求窗口更大）判定冲突", () => {
    const existing = [
      makeExisting({
        requestedStartAt: new Date("2026-07-10T09:00:00.000Z"),
        requestedEndAt: new Date("2026-07-10T10:00:00.000Z"),
      }),
    ];
    const result = detectBorrowConflict(existing, {
      equipmentId: "equip-1",
      requestedStartAt: new Date("2026-07-10T08:00:00.000Z"),
      requestedEndAt: new Date("2026-07-10T11:00:00.000Z"),
    });
    expect(result.hasConflict).toBe(true);
    expect(result.conflictingRecordIds).toEqual(["existing-1"]);
  });
});

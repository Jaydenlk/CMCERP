// `equipment-status.util.spec.ts` — `Equipment.status` 状态机守卫单测
// （《数据模型》§7.2.1，trap-6：本文件与 `borrow-record-state-machine.ts`
// 是两条独立状态机，互不导入）。
import {
  assertEquipmentStatusTransitionLegal,
  IllegalEquipmentStatusTransitionError,
} from "./equipment-status.util";

describe("assertEquipmentStatusTransitionLegal", () => {
  it("available -> reserved 合法（任务联动预留）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("available", "reserved")).not.toThrow();
  });

  it("available -> borrowed 合法（借出）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("available", "borrowed")).not.toThrow();
  });

  it("borrowed -> available 合法（归还）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("borrowed", "available")).not.toThrow();
  });

  it("available -> maintenance 合法（转维修）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("available", "maintenance")).not.toThrow();
  });

  it("maintenance -> available 合法（维修完成）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("maintenance", "available")).not.toThrow();
  });

  it("available -> retired 合法（报废）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("available", "retired")).not.toThrow();
  });

  it("maintenance -> retired 合法（维修中报废）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("maintenance", "retired")).not.toThrow();
  });

  it("retired -> available 非法（终态）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("retired", "available")).toThrow(
      IllegalEquipmentStatusTransitionError,
    );
  });

  it("borrowed -> retired 非法（借出中不可直接报废）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("borrowed", "retired")).toThrow(
      IllegalEquipmentStatusTransitionError,
    );
  });

  it("reserved -> borrowed 合法（预留后借出）", () => {
    expect(() => assertEquipmentStatusTransitionLegal("reserved", "borrowed")).not.toThrow();
  });
});

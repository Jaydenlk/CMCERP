// `Equipment.status` 状态机守卫 — 《数据模型》§7.2.1。
//
// trap-1/trap-6 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上
// 但各自状态机独立；本文件仅负责 `Equipment.status`，与
// `borrow-record-state-machine.ts`（`BorrowRecord.status`）是两条独立状态机，
// 禁止互相导入、禁止把借还流程状态误写进本字段（trap-6 红线原文）。也禁止
// 被抽成通用 `setStatus()` 工具函数跨实体复用（trap-1）。
//
// 状态图严格对齐《数据模型》§7.2.1 原文：
//   available ⇄ reserved（任务联动预留）--借出--> borrowed --归还--> available
//   available --转维修--> maintenance --维修完成--> available
//   available/maintenance --报废--> retired（终态）
import { EquipmentStatus } from "./entities/equipment.entity";

const LEGAL_TRANSITIONS: Readonly<Record<EquipmentStatus, readonly EquipmentStatus[]>> = {
  available: ["reserved", "borrowed", "maintenance", "retired"],
  reserved: ["available", "borrowed"],
  borrowed: ["available"],
  maintenance: ["available", "retired"],
  retired: [],
};

export class IllegalEquipmentStatusTransitionError extends Error {
  constructor(from: EquipmentStatus, to: EquipmentStatus) {
    super(`Equipment.status 非法迁移：不能从 '${from}' 迁到 '${to}'（《数据模型》§7.2.1）`);
    this.name = "IllegalEquipmentStatusTransitionError";
  }
}

/** 判据：《数据模型》§7.2.1 状态图是否允许 `from -> to` 这条弧。 */
export function assertEquipmentStatusTransitionLegal(
  from: EquipmentStatus,
  to: EquipmentStatus,
): void {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalEquipmentStatusTransitionError(from, to);
  }
}

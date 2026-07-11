// `Announcement.status` 状态机守卫 — docs/17 §4 ANN-1 领域模型逐字：
// "status DRAFT/PUBLISHED/ARCHIVED 终态不可恢复"。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自
// 状态机独立；本文件仅负责 `Announcement.status`，不与其余实体的同名字段
// 互相导入（同 `equipment-status.util.ts`/`borrow-record-state-machine.ts`
// 先例，一实体一状态机文件）。
//
// 状态图：DRAFT --发布--> PUBLISHED --归档--> ARCHIVED（终态，无任何出弧）。
// DRAFT 本身也可直接归档（未发布过的草稿被废弃）。PUBLISHED/ARCHIVED 均不可
// 回退到更早的状态（"终态不可恢复"对 ARCHIVED 逐字适用；PUBLISHED 不可退回
// DRAFT 是"发布后必须走 correction 新 revision 而非撤回"这一卡文语义的直接
// 推论，同样不可逆）。
import { AnnouncementStatus } from "./entities/announcement.entity";

const LEGAL_TRANSITIONS: Readonly<Record<AnnouncementStatus, readonly AnnouncementStatus[]>> = {
  DRAFT: ["PUBLISHED", "ARCHIVED"],
  PUBLISHED: ["ARCHIVED"],
  ARCHIVED: [],
};

export class IllegalAnnouncementStatusTransitionError extends Error {
  constructor(from: AnnouncementStatus, to: AnnouncementStatus) {
    super(`Announcement.status 非法迁移：不能从 '${from}' 迁到 '${to}'（终态不可恢复）`);
    this.name = "IllegalAnnouncementStatusTransitionError";
  }
}

/** 判据：`from -> to` 这条弧是否合法；`from === to` 视为幂等允许（`archive` 端点幂等要求）。 */
export function assertAnnouncementStatusTransitionLegal(
  from: AnnouncementStatus,
  to: AnnouncementStatus,
): void {
  if (from === to) return;
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalAnnouncementStatusTransitionError(from, to);
  }
}

// 技能标签枚举全集常量 — 供 DTO 校验复用，逐字对齐
// `../entities/member-skill.entity.ts` 导出的 `SkillTag` 字面量联合类型
// （《数据模型》§2.2，PRD §4.1 技能标签枚举共 17 项）。独立成常量文件而非
// 直接在各 DTO 内重复书写整个字面量数组，避免 17 项枚举值在多个 DTO 文件
// 间复制粘贴产生不一致风险。
import type { SkillTag } from "../entities/member-skill.entity";

export const SKILL_TAGS: readonly SkillTag[] = [
  "人像",
  "活动跟拍",
  "纪实",
  "风光",
  "产品",
  "证件合影",
  "采访",
  "延时",
  "航拍",
  "Vlog",
  "直播导播",
  "修图",
  "调色",
  "剪辑",
  "字幕",
  "动效包装",
  "音频",
];

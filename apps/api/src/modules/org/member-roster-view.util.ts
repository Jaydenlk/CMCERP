// `org/` 模块对外可见字段的白名单序列化 + 手机号打码 — 《数据模型》§2.1
// `phoneMaskedForList`（"计算列：非管理角色列表展示时手机号中间四位打码，
// 不落库为独立字段，由查询层派生"）与《任务卡》红线"phoneMaskedForList
// 打码逻辑必须在查询层生效，不得由前端隐藏"的落地入口。
//
// 与 `../auth/member-view.util.ts` 同为白名单（非黑名单）序列化风格：本文件
// 额外覆盖"列表展示打码"与"附带技能标签"两个 auth 模块 `toPublicMember()`
// 不需要处理的场景，因此不直接复用该文件，而是新增本文件（单一职责——
// `auth/member-view.util.ts` 只服务 auth 七端点响应体形状）。
import { Member } from "./entities/member.entity";
import { SkillTag } from "./entities/member-skill.entity";

/** 手机号中间四位打码，如 `13800001111` -> `138****1111`；过短号码全打码兜底 */
export function maskPhone(phone: string): string {
  if (phone.length <= 7) {
    return "*".repeat(phone.length);
  }
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

/** `GET /org/members` 干事视角行项 — 仅"姓名/部门/技能标签等基础名录字段"+打码手机号 */
export interface MemberRosterListItem {
  id: string;
  name: string;
  department: Member["department"];
  skillTags: SkillTag[];
  phone: string;
}

export function toMemberRosterListItem(
  member: Member,
  skillTags: SkillTag[],
): MemberRosterListItem {
  return {
    id: member.id,
    name: member.name,
    department: member.department,
    skillTags,
    phone: maskPhone(member.phone),
  };
}

/** `GET /org/members`（DH+）/`GET /org/members/:id` 完整视角 */
export interface MemberFullView {
  id: string;
  name: string;
  studentId: string;
  grade: string;
  major: string | null;
  phone: string;
  email: string | null;
  department: Member["department"];
  baseRole: Member["baseRole"];
  status: Member["status"];
  authProvider: Member["authProvider"];
  skillTags: SkillTag[];
  createdAt: Date;
  updatedAt: Date;
}

export function toMemberFullView(member: Member, skillTags: SkillTag[]): MemberFullView {
  return {
    id: member.id,
    name: member.name,
    studentId: member.studentId,
    grade: member.grade,
    major: member.major,
    phone: member.phone,
    email: member.email,
    department: member.department,
    baseRole: member.baseRole,
    status: member.status,
    authProvider: member.authProvider,
    skillTags,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  };
}

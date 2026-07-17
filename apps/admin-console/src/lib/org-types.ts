// org/ 模块前端类型与展示文案映射 —— 字段/枚举逐字对齐真实后端实体，见
// `apps/api/src/modules/org/entities/member.entity.ts`、
// `apps/api/src/modules/org/entities/member-skill.entity.ts`、
// `apps/api/src/modules/org/entities/role-assignment.entity.ts`。
// D1-ORG 是全新页面（0 mock 历史），本文件不带 "mock-" 前缀。

export type MemberDepartment = "photo" | "video";
export type MemberBaseRole = "instructor" | "chair" | "department_head" | "staff";
export type MemberStatus = "active" | "on_leave" | "dormant" | "departed";
export type MemberAuthProvider = "feishu_oauth" | "invite_code";

export type SkillCategory = "photography" | "videography" | "postproduction";
export type SkillProficiency = "novice" | "skilled" | "expert";

export type RoleAssignmentType = "project_leader" | "equipment_manager" | "system_admin";

/** `GET /org/members` 干事视角行项（打码手机号，无学号/状态/角色）。 */
export interface MemberRosterListItem {
  id: string;
  name: string;
  department: MemberDepartment;
  skillTags: string[];
  phone: string;
}

/** `GET /org/members`（DH+）/`GET /org/members/:id` 完整视角。 */
export interface MemberFullView {
  id: string;
  name: string;
  studentId: string;
  grade: string;
  major: string | null;
  phone: string;
  email: string | null;
  department: MemberDepartment;
  baseRole: MemberBaseRole;
  status: MemberStatus;
  authProvider: MemberAuthProvider;
  skillTags: string[];
  createdAt: string;
  updatedAt: string;
}

export type MemberListRow = MemberFullView | MemberRosterListItem;

/** 真实后端按调用者角色返回两种形状之一（studentId 仅完整视角有），本函数作
 * 前端唯一的形状判别入口，不重复请求角色信息来推断。 */
export function isMemberFullView(row: MemberListRow): row is MemberFullView {
  return "studentId" in row;
}

export interface MemberSkill {
  id: string;
  memberId: string;
  skillCategory: SkillCategory;
  skillTag: string;
  proficiency: SkillProficiency;
  equipmentProficiencyTags: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoleAssignmentView {
  id: string;
  memberId: string;
  roleType: RoleAssignmentType;
  scopeProjectId: string | null;
  assignedByMemberId: string | null;
  startedAt: string;
  endedAt: string | null;
}

export const DEPARTMENT_LABEL: Record<MemberDepartment, string> = {
  photo: "摄影",
  video: "摄像",
};

export const BASE_ROLE_LABEL: Record<MemberBaseRole, string> = {
  instructor: "指导老师",
  chair: "主席",
  department_head: "部长",
  staff: "干事",
};

export const MEMBER_STATUS_LABEL: Record<MemberStatus, string> = {
  active: "在岗",
  on_leave: "请假",
  dormant: "休眠",
  departed: "已离队",
};

export const MEMBER_STATUS_TONE: Record<MemberStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  active: "success",
  on_leave: "warning",
  dormant: "neutral",
  departed: "danger",
};

/** `member-status.state-machine.ts LEGAL_TRANSITIONS` 逐字对齐，供前端只展示
 * 合法的下一状态选项（真实拒绝仍由后端把关，这里只是不让用户点选注定被拒的
 * 选项，属于体验优化不是安全边界）。 */
export const MEMBER_STATUS_LEGAL_NEXT: Record<MemberStatus, MemberStatus[]> = {
  active: ["on_leave", "dormant", "departed"],
  on_leave: ["active", "dormant", "departed"],
  dormant: ["active", "on_leave", "departed"],
  departed: [],
};

export const AUTH_PROVIDER_LABEL: Record<MemberAuthProvider, string> = {
  feishu_oauth: "飞书登录",
  invite_code: "邀请码注册",
};

export const SKILL_CATEGORY_LABEL: Record<SkillCategory, string> = {
  photography: "摄影",
  videography: "摄像",
  postproduction: "后期",
};

export const SKILL_PROFICIENCY_LABEL: Record<SkillProficiency, string> = {
  novice: "新手",
  skilled: "熟练",
  expert: "精通",
};

/** 技能标签枚举全集，逐字对齐
 * `apps/api/src/modules/org/dto/skill-tags.const.ts`（PRD §4.1 共 17 项）。 */
export const SKILL_TAGS: readonly string[] = [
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

export const ROLE_ASSIGNMENT_TYPE_LABEL: Record<RoleAssignmentType, string> = {
  project_leader: "项目组长",
  equipment_manager: "器材管理员",
  system_admin: "系统管理员",
};

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

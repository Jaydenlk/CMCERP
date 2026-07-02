// `Member` 对外可见字段的白名单序列化 — 红线（《任务卡》T03 禁止触碰清单第3条）：
// "禁止让 passwordHash 出现在任何响应体中"。
//
// 用白名单（逐字段挑选）而非黑名单（`delete member.passwordHash`）实现，
// 是刻意的纵深防御选择：即便未来 `Member` 实体新增其他敏感字段，本函数
// 也不会因"忘记加进排除列表"而意外泄漏，只会因"忘记加进白名单"而缺字段
// （缺字段是显性 bug，容易在联调时发现；意外泄漏是隐性安全事故，往往
// 发现不了）。
import { Member } from "../org/entities/member.entity";

export interface PublicMemberView {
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
  createdAt: Date;
  updatedAt: Date;
}

export function toPublicMember(member: Member): PublicMemberView {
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
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  };
}

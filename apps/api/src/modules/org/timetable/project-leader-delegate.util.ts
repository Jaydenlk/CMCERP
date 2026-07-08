// 项目组长代填课表有效性判断 — 《数据模型》§2.3 判据（机械可判定，逐字）：
// "项目组长的'代填课表可见性例外'（PRD §3.3）仅在存在一条
// `RoleAssignment(roleType='project_leader', scopeProjectId=X, endedAt IS
// NULL)` 且目标成员在 `ProjectMember(projectId=X)` 当前有效名单内时成立；
// 任一条件不满足即拒绝例外查询。"
//
// T19 回填（消除 T06 遗留的"待 T19 补充"TODO 标记，见《任务卡》T06 STOP 点
// 原文"T19 交付时必须消除此 TODO"）：`Project`/`ProjectMember` 实体已由 T19
// 落地（`../../project/entities/project-member.entity.ts`），本函数从此前
// 恒 `false` 的安全默认桩改为真实联表查询——
// `ProjectMember.projectId = scopeProjectId AND ProjectMember.memberId =
// targetMemberId AND ProjectMember.leftAt IS NULL`，命中即视为"目标成员在
// 本组当前有效名单内"，返回 `true`；未命中（含目标成员从未加入、或已被
// 移出写入 `leftAt`）一律返回 `false`。
//
// 调用方（`timetable.service.ts`）负责先确认调用者存在生效的
// `RoleAssignment(roleType='project_leader', endedAt IS NULL)` 并取出其
// `scopeProjectId`，本函数只负责"目标成员是否在该项目当前有效名单内"这一
// 半边判断，函数本身改为 `async`（需要一次真实仓储查询）。
import { IsNull, Repository } from "typeorm";
import { ProjectMember } from "../../project/entities/project-member.entity";

export async function isMemberInProjectLeaderGroup(
  projectMemberRepo: Pick<Repository<ProjectMember>, "findOneBy">,
  scopeProjectId: string,
  targetMemberId: string,
): Promise<boolean> {
  const row = await projectMemberRepo.findOneBy({
    projectId: scopeProjectId,
    memberId: targetMemberId,
    leftAt: IsNull(),
  });
  return row !== null;
}

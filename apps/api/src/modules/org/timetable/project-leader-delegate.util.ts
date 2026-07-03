// 项目组长代填课表有效性判断 — 《数据模型》§2.3 判据（机械可判定，逐字）：
// "项目组长的'代填课表可见性例外'（PRD §3.3）仅在存在一条
// `RoleAssignment(roleType='project_leader', scopeProjectId=X, endedAt IS
// NULL)` 且目标成员在 `ProjectMember(projectId=X)` 当前有效名单内时成立；
// 任一条件不满足即拒绝例外查询。"
//
// 《任务卡》T06 禁止触碰清单第3条 + STOP 点（逐字）："此时 `Project`/
// `ProjectMember` 实体尚未建成（T19 才建），本任务需声明依赖但可先实现
// 校验逻辑框架，留 `[待T19补充]` 标记于代码注释，不得因 `Project` 未就绪
// 而放宽校验逻辑本身"；STOP 点续："允许桩函数返回'暂不允许代填'作为保守
// 默认（安全默认值），待 T19 完成后回填真实逻辑（在代码 TODO 中登记，T19
// 交付时必须消除此 TODO，否则 T19 残留扫描判违规）"。
//
// 调用方（`timetable.service.ts`）负责先确认调用者存在生效的
// `RoleAssignment(roleType='project_leader', endedAt IS NULL)` 并取出其
// `scopeProjectId`，本函数只负责"目标成员是否在该项目当前有效名单内"这一
// 半边判断——这一半边在 `ProjectMember` 未建成前无法查真实数据，故保守
// 返回 `false`（拒绝），不得放宽为默认允许。
// 桩函数签名保留真实参数名（供 T19 落地时直接补写查询逻辑），故意先声明
// 未使用；整个函数体范围内关闭 `no-unused-vars`，落地真实逻辑后一并移除
// 本行禁用注释（与下方 TODO 同批清理）。
/* eslint-disable @typescript-eslint/no-unused-vars */
export function isMemberInProjectLeaderGroup(
  scopeProjectId: string,
  targetMemberId: string,
): boolean {
  // TODO[待T19补充]：`ProjectMember` 实体落地后，在此处补充真实联表查询——
  // `ProjectMember.projectId = scopeProjectId AND ProjectMember.memberId =
  // targetMemberId AND ProjectMember.leftAt IS NULL`。T19 交付时必须消除
  // 本 TODO（否则 T19 残留扫描判违规，见《任务卡》T06 STOP 点原文）。
  return false;
}
/* eslint-enable @typescript-eslint/no-unused-vars */

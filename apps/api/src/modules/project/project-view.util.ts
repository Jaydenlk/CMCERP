// `project/` 视图映射 — 供 `project.service.ts` 各方法组装响应体，集中控制
// 对外暴露的字段集合（与 `../task/task-view.util.ts` 同样的设计思路）。
import { Project } from "./entities/project.entity";
import { ProjectMember } from "./entities/project-member.entity";

export function toProjectView(project: Project) {
  return {
    id: project.id,
    name: project.name,
    goal: project.goal,
    department: project.department,
    startAt: project.startAt,
    endAt: project.endAt,
    status: project.status,
    published: project.published,
    publicVisible: project.publicVisible,
    coverAssetId: project.coverAssetId,
    wrapupReportKnowledgeItemId: project.wrapupReportKnowledgeItemId,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

export function toProjectMemberView(member: ProjectMember) {
  return {
    id: member.id,
    projectId: member.projectId,
    memberId: member.memberId,
    joinedAt: member.joinedAt,
    leftAt: member.leftAt,
  };
}

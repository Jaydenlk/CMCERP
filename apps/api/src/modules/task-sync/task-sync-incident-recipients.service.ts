import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";

export type TaskSyncIncidentRecipientQuery =
  | {
      readonly kind: "task";
      readonly bindingId: string;
      readonly editorMemberIds: readonly string[];
    }
  | { readonly kind: "system" };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function requireUuid(value: string, field: "bindingId" | "editorMemberId"): string {
  if (!UUID_PATTERN.test(value)) throw new Error(`Invalid ${field}`);
  return value.toLowerCase();
}

function sortedIds(ids: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(ids)].sort());
}

@Injectable()
export class TaskSyncIncidentRecipientsService {
  constructor(
    @InjectRepository(TaskSyncBinding)
    private readonly bindingRepository: Repository<TaskSyncBinding>,
    @InjectRepository(Task)
    private readonly taskRepository: Repository<Task>,
    @InjectRepository(TaskAssignment)
    private readonly assignmentRepository: Repository<TaskAssignment>,
    @InjectRepository(Member)
    private readonly memberRepository: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepository: Repository<RoleAssignment>,
  ) {}

  async resolve(query: TaskSyncIncidentRecipientQuery): Promise<readonly string[]> {
    return query.kind === "task"
      ? this.resolveTaskRecipients(query)
      : this.resolveSystemRecipients();
  }

  private async resolveTaskRecipients(
    query: Extract<TaskSyncIncidentRecipientQuery, { readonly kind: "task" }>,
  ): Promise<readonly string[]> {
    const bindingId = requireUuid(query.bindingId, "bindingId");
    const editorMemberIds = query.editorMemberIds.map((id) =>
      requireUuid(id, "editorMemberId"),
    );
    const binding = await this.bindingRepository.findOne({
      select: { taskId: true },
      where: { id: bindingId },
    });
    if (!binding) throw new Error("Task sync binding not found");

    const task = await this.taskRepository.findOne({
      select: { createdByMemberId: true },
      where: { id: binding.taskId },
    });
    if (!task) throw new Error("Task for sync binding not found");

    const assignments = await this.assignmentRepository.find({
      select: { inviteeMemberId: true, claimedByMemberId: true },
      where: { taskId: binding.taskId, confirmStatus: "confirmed" },
    });
    const candidateIds = new Set<string>([
      task.createdByMemberId,
      ...editorMemberIds,
    ]);
    for (const assignment of assignments) {
      if (assignment.inviteeMemberId) candidateIds.add(assignment.inviteeMemberId);
      if (assignment.claimedByMemberId) candidateIds.add(assignment.claimedByMemberId);
    }

    const members = await this.memberRepository.find({
      select: { id: true },
      where: { id: In([...candidateIds]), status: "active" },
      order: { id: "ASC" },
    });
    return sortedIds(members.map(({ id }) => id));
  }

  private async resolveSystemRecipients(): Promise<readonly string[]> {
    const [chairs, currentAdministrators] = await Promise.all([
      this.memberRepository.find({
        select: { id: true },
        where: { baseRole: "chair", status: "active" },
      }),
      this.roleAssignmentRepository.find({
        select: { memberId: true },
        where: { roleType: "system_admin", endedAt: IsNull() },
      }),
    ]);
    const administratorIds = sortedIds(
      currentAdministrators.map(({ memberId }) => memberId),
    );
    const activeAdministrators =
      administratorIds.length === 0
        ? []
        : await this.memberRepository.find({
            select: { id: true },
            where: { id: In([...administratorIds]), status: "active" },
          });

    return sortedIds([
      ...chairs.map(({ id }) => id),
      ...activeAdministrators.map(({ id }) => id),
    ]);
  }
}

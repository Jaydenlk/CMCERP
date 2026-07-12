// `GET /approvals` query — 供 task/equipment/recruitment 各模块通用查询某个
// subject 的审批记录（审批历史/双审进度），供 admin-console 详情页展示。
import { IsIn, IsString } from "class-validator";
import type { ApprovalSubjectType } from "../entities/approval-record.entity";
import { ApiProperty } from "@nestjs/swagger";

const SUBJECT_TYPES: ApprovalSubjectType[] = [
  "task_self_creation",
  "task_delivery_review",
  "creative_video_dual_review",
  "equipment_borrow",
  "recruitment_onboarding",
];

export class ListApprovalsQueryDto {
  @ApiProperty({ enum: ["task_self_creation", "task_delivery_review", "creative_video_dual_review", "equipment_borrow", "recruitment_onboarding"] })
  @IsIn(SUBJECT_TYPES)
  subjectType!: ApprovalSubjectType;

  @ApiProperty({ type: String })
  @IsString()
  subjectId!: string;
}

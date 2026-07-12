// `POST /tasks/:id/dispatch` body — 《接口》§3.2 行5：
// `{ method, inviteeMemberId?, requiredHeadcount? }`，三种派发方式对应
// 《数据模型》§4.3 `TaskAssignment`。
//
// 关键决定（交付报告"关键决定"一节详述）：`role` 字段《数据模型》§4.3 标注
// 必填，但《接口》§3.2 dispatch 行 body 字面未列出，属文档字段口径缺口；
// 本 DTO 补充为可选字段，缺省按 `both`（摄影+摄像不区分）处理，不新增
// 接口层字面未提及的强制校验。
import { IsIn, IsInt, IsOptional, IsUUID, Min } from "class-validator";
import type { TaskAssignmentMethod, TaskAssignmentRole } from "../entities/task-assignment.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const METHODS: TaskAssignmentMethod[] = ["direct_assign", "square_claim", "assign_confirm"];
const ROLES: TaskAssignmentRole[] = ["photography", "videography", "both"];

export class DispatchTaskDto {
  @ApiProperty({ enum: ["direct_assign", "square_claim", "assign_confirm"] })
  @IsIn(METHODS)
  method!: TaskAssignmentMethod;

  /**
   * `method='assign_confirm'` 时必填（受邀人）；本实现同时复用本字段承载
   * `method='direct_assign'` 的直接指派目标人（数据模型未给 `direct_assign`
   * 单列目标字段，见交付报告"关键决定"一节），`method='square_claim'` 时
   * 不适用（广场任务发布时尚无目标人，由后续 respond() 认领）。
   */
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  inviteeMemberId?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Min(1)
  @IsInt()
  requiredHeadcount?: number;

  @ApiPropertyOptional({ enum: ["photography", "videography", "both"] })
  @IsOptional()
  @IsIn(ROLES)
  role?: TaskAssignmentRole;
}

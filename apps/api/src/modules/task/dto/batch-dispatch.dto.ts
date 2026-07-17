// `GET /tasks/batch-token`、`POST /tasks/batch-dispatch` 请求/响应 DTO —
// G48（docs/25 §「G48 — task 域 batch-token 后端 HTTP 端点缺」）。
//
// 背景：`TaskBatchTokenStore`（`../task-batch-token.store.ts`）早已是真实
// Redis 一次性令牌存储，但缺 HTTP 契约层。本文件的字段口径与
// `BatchDispatchTokenPayload`（token 内部负载）、admin-console 既有
// `bff-contracts/batch-dispatch.ts`（前端已假定的 shape，见
// `wt/wireB-task/DELIVERY-B-TASK-APPROVAL.md` §2.2/§2.3）保持一致，接线时
// 前端 BFF 可直接切真，零字段转换。
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsArray, IsIn, IsOptional, IsString, IsUUID } from "class-validator";
import type { TaskAssignmentMethod, TaskAssignmentRole } from "../entities/task-assignment.entity";

/** `GET /tasks/batch-token` query。 */
export class BatchTokenQueryDto {
  @ApiProperty({ description: "batch-dispatch 深链一次性 token" })
  @IsString()
  token!: string;
}

const METHODS: TaskAssignmentMethod[] = ["direct_assign", "square_claim", "assign_confirm"];
const ROLES: TaskAssignmentRole[] = ["photography", "videography", "both"];

/** `POST /tasks/batch-dispatch` 请求体：token 校验通过后，逐条对
 * token 绑定的 `taskIds`（或调用方显式传入、且必须是 token 绑定子集的
 * `taskIds`）执行 `TaskService.dispatchTask()`。 */
export class BatchDispatchRequestDto {
  @ApiProperty({ description: "batch-dispatch 深链一次性 token" })
  @IsString()
  token!: string;

  @ApiPropertyOptional({
    type: [String],
    description: "显式指定要派发的任务子集；缺省时使用 token 绑定的全部 taskIds",
  })
  @IsOptional()
  @IsArray()
  @IsUUID("4", { each: true })
  taskIds?: string[];

  @ApiProperty({ enum: ["direct_assign", "square_claim", "assign_confirm"] })
  @IsIn(METHODS)
  method!: TaskAssignmentMethod;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  inviteeMemberId?: string;

  @ApiPropertyOptional({ enum: ["photography", "videography", "both"] })
  @IsOptional()
  @IsIn(ROLES)
  role?: TaskAssignmentRole;
}

export class BatchDispatchFailureItemDto {
  @ApiProperty({ format: "uuid" }) taskId!: string;
  @ApiProperty() message!: string;
}

export class BatchDispatchResultDto {
  @ApiProperty({ type: [String] }) dispatched!: string[];
  @ApiProperty({ type: () => [BatchDispatchFailureItemDto] }) failed!: BatchDispatchFailureItemDto[];
}

/** `GET /tasks/batch-token?token=` 响应——只读校验（不消费），供批量派发页
 * 渲染前先确认链接是否仍有效。`valid=false` 时 `taskIds` 恒为空数组。 */
export class BatchTokenValidationDto {
  @ApiProperty() valid!: boolean;

  @ApiProperty({ type: [String] }) taskIds!: string[];

  @ApiPropertyOptional({ enum: ["direct_assign", "square_claim", "assign_confirm"] })
  method?: TaskAssignmentMethod;

  @ApiPropertyOptional({ type: String })
  inviteeMemberId?: string;

  @ApiPropertyOptional({ enum: ["photography", "videography", "both"] })
  role?: TaskAssignmentRole;
}

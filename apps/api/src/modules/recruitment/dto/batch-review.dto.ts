// `GET /recruitment/applications/batch-token`、
// `POST /recruitment/applications/batch-review` 请求/响应 DTO — G52
// （docs/25 §「G52 — recruitment 域 batch-token/batch-review 后端设施完全
// 不存在」）。字段口径与 `RecruitmentBatchTokenStore`（token 内部负载）、
// admin-console 既有 `bff-contracts/batch-review.ts`（前端已假定的 shape，
// 见 `wt/wireB-recruit/DELIVERY-B-RECRUIT.md` §1 行16-17）保持一致，接线时
// 前端 BFF 可直接切真。
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsArray, IsIn, IsOptional, IsString, IsUUID } from "class-validator";
import type { ReviewApplicationDecision } from "./review-application.dto";

const DECISIONS: ReviewApplicationDecision[] = ["approved", "rejected"];

/** `GET /recruitment/applications/batch-token` query。 */
export class BatchReviewTokenQueryDto {
  @ApiProperty({ description: "batch-review 深链一次性 token" })
  @IsString()
  token!: string;
}

/** `POST /recruitment/applications/batch-review` 请求体：token 校验通过后，
 * 逐条对 token 绑定的 `applicationIds`（或调用方显式传入、且必须是 token
 * 绑定子集的 `applicationIds`）执行 `RecruitmentService.reviewApplication()`。
 * 与 `../../task/dto/batch-dispatch.dto.ts BatchDispatchRequestDto` 同一
 * 形状约定（`taskIds?` 对应本处 `applicationIds?`）。 */
export class BatchReviewRequestDto {
  @ApiProperty({ description: "batch-review 深链一次性 token" })
  @IsString()
  token!: string;

  @ApiPropertyOptional({
    type: [String],
    description: "显式指定要审查的报名子集；缺省时使用 token 绑定的全部 applicationIds",
  })
  @IsOptional()
  @IsArray()
  @IsUUID("4", { each: true })
  applicationIds?: string[];

  @ApiProperty({ enum: ["approved", "rejected"] })
  @IsIn(DECISIONS)
  decision!: ReviewApplicationDecision;
}

export class BatchReviewFailureItemDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty() message!: string;
}

export class BatchReviewResultDto {
  @ApiProperty({ type: [String] }) approved!: string[];
  @ApiProperty({ type: () => [BatchReviewFailureItemDto] }) failed!: BatchReviewFailureItemDto[];
}

/** `GET /recruitment/applications/batch-token?token=` 响应——只读校验（不
 * 消费）。`valid=false` 时 `applicationIds` 恒为空数组。 */
export class BatchReviewTokenValidationDto {
  @ApiProperty() valid!: boolean;

  @ApiProperty({ type: [String] }) applicationIds!: string[];
}

// `GET /invite-codes/:id/usage-records` 响应 — G42（docs/23 §5 后端缺口，
// docs/14 任务卡台账）。字段口径逐字对齐《数据模型》§12.3
// `InviteCodeUsageRecord`：`inviteCodeId`/`usedByMemberId`/`usedAt` 三个持久化
// 字段；`usedByMemberName` 为便于前端展示而附加的只读派生字段（关联查询
// `Member.name`，不落库、不新增列），同 `../../public/dto/public-response.dto.ts`
// 已确立的"响应 DTO + @ApiProperty"写法。
import { ApiProperty } from "@nestjs/swagger";

export class InviteCodeUsageRecordItemDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty({ format: "uuid" }) inviteCodeId!: string;
  @ApiProperty({ format: "uuid" }) usedByMemberId!: string;
  /** 关联 `Member.name`（《数据模型》§2.1），供前端直接展示，不是 §12.3 持久化字段本身。 */
  @ApiProperty() usedByMemberName!: string;
  @ApiProperty({ format: "date-time" }) usedAt!: string;
}

export class InviteCodeUsageRecordListResponseDto {
  @ApiProperty({ type: () => [InviteCodeUsageRecordItemDto] })
  data!: InviteCodeUsageRecordItemDto[];
}

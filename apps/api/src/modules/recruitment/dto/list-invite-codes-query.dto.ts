// `GET /invite-codes` query — 《接口》§3.11 行5：`status`/分页。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { InviteCodeStatus } from "../../auth/entities/invite-code.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const STATUSES: InviteCodeStatus[] = ["active", "exhausted", "expired", "revoked"];

export class ListInviteCodesQueryDto {
  @ApiPropertyOptional({ enum: ["active", "exhausted", "expired", "revoked"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: InviteCodeStatus;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}

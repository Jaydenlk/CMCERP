// `PATCH /org/members/:id/status` body — 《接口》§3.1 行4。
import { IsDateString, IsIn, IsOptional } from "class-validator";
import type { MemberStatus } from "../entities/member.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const STATUSES: MemberStatus[] = ["active", "on_leave", "dormant", "departed"];

export class UpdateMemberStatusDto {
  @ApiProperty({ enum: ["active", "on_leave", "dormant", "departed"] })
  @IsIn(STATUSES)
  status!: MemberStatus;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  departedAt?: string;
}

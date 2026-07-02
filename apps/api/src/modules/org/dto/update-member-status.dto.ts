// `PATCH /org/members/:id/status` body — 《接口》§3.1 行4。
import { IsDateString, IsIn, IsOptional } from "class-validator";
import type { MemberStatus } from "../entities/member.entity";

const STATUSES: MemberStatus[] = ["active", "on_leave", "dormant", "departed"];

export class UpdateMemberStatusDto {
  @IsIn(STATUSES)
  status!: MemberStatus;

  @IsOptional()
  @IsDateString()
  departedAt?: string;
}

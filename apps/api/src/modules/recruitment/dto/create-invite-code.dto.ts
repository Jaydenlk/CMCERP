// `POST /invite-codes` body — 《接口》§3.11 行4。
import { IsDateString, IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { InviteCodeType } from "../../auth/entities/invite-code.entity";

const CODE_TYPES: InviteCodeType[] = ["single_use", "batch"];

export class CreateInviteCodeDto {
  @IsIn(CODE_TYPES)
  codeType!: InviteCodeType;

  /** `codeType='single_use'` 时应用层强制视为 1（《数据模型》§12.2 约束列）。 */
  @IsOptional()
  @IsInt()
  @Min(1)
  maxUses?: number;

  /** 未传时默认按 `.env INVITE_CODE_DEFAULT_EXPIRY_DAYS` 计算（《架构》§7）。 */
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

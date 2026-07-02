// `GET /audit-logs` 查询参数 — 《接口》§3.12 行1。
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Min,
} from "class-validator";
import type { AuditActionType } from "../entities/audit-log.entity";

const ACTION_TYPES: AuditActionType[] = [
  "view_other_member_data",
  "export_data",
  "config_change",
  "privilege_escalation_query",
];

export class GetAuditLogsQueryDto {
  @IsOptional()
  @IsUUID()
  actorMemberId?: string;

  @IsOptional()
  @IsUUID()
  targetMemberId?: string;

  @IsOptional()
  @IsIn(ACTION_TYPES)
  actionType?: AuditActionType;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  /** 《接口》§1.6 分页约定：默认 1 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  /**
   * 《接口》§1.6 分页约定：默认 20，上限 100——注意上限校验判据是"服务端
   * 强制截断为 100 并在 meta 如实返回，不报错拒绝"，因此本 DTO 不加
   * `@Max(100)`（那会变成拒绝请求），截断逻辑放在 `privacy.service.ts`。
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize = 20;
}

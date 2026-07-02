// `PATCH /privacy/retention-config/:dataCategory` 请求体 — 《接口》§3.12 行3。
import { IsIn, IsInt, Min } from "class-validator";
import type { DataRetentionCleanupAction } from "../entities/data-retention-config.entity";

const CLEANUP_ACTIONS: DataRetentionCleanupAction[] = ["anonymize", "archive_only"];

export class UpdateRetentionConfigDto {
  @IsInt()
  @Min(0)
  retentionDays!: number;

  @IsIn(CLEANUP_ACTIONS)
  cleanupAction!: DataRetentionCleanupAction;
}

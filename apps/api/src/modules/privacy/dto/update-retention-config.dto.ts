// `PATCH /privacy/retention-config/:dataCategory` 请求体 — 《接口》§3.12 行3。
import { IsIn, IsInt, Min } from "class-validator";
import type { DataRetentionCleanupAction } from "../entities/data-retention-config.entity";
import { ApiProperty } from "@nestjs/swagger";

const CLEANUP_ACTIONS: DataRetentionCleanupAction[] = ["anonymize", "archive_only"];

export class UpdateRetentionConfigDto {
  @ApiProperty({ type: Number })
  @IsInt()
  @Min(0)
  retentionDays!: number;

  @ApiProperty({ enum: ["anonymize", "archive_only"] })
  @IsIn(CLEANUP_ACTIONS)
  cleanupAction!: DataRetentionCleanupAction;
}

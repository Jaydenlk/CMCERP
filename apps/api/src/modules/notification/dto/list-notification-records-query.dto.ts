// `GET /notification/records` query — 《接口》§3.10 行3
// （query：`channel`/`status`/时间范围，权限 `SELF`——仅自己收到的）。
//
// `recipientMemberId` 非文档表格字面列出的 query 参数，属本实现对"干事查
// 他人通知记录 → 403"这条异常测试要点的落地方式：`SELF` 范围默认服务端用
// `request.user.memberId` 静默限定（不信任客户端传参），但若调用方显式传入
// 一个不等于自己的 `recipientMemberId`，视为明确尝试越权查询，直接
// 403（而非静默忽略该参数），比"完全忽略参数"更符合《接口》§3.10 行3
// 表格"异常测试要点"给出的显式 403 语义。
import { Type } from "class-transformer";
import { IsIn, IsISO8601, IsOptional, IsUUID } from "class-validator";
import { NOTIFICATION_CHANNEL_NAMES } from "../entities/notification-rule.entity";
import type { NotificationChannelName } from "../entities/notification-rule.entity";
import { NOTIFICATION_RECORD_STATUSES } from "../entities/notification-record.entity";
import type { NotificationRecordStatus } from "../entities/notification-record.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class ListNotificationRecordsQueryDto {
  @ApiPropertyOptional({ enum: NOTIFICATION_CHANNEL_NAMES })
  @IsOptional()
  @IsIn(NOTIFICATION_CHANNEL_NAMES)
  channel?: NotificationChannelName;

  @ApiPropertyOptional({ enum: NOTIFICATION_RECORD_STATUSES })
  @IsOptional()
  @IsIn(NOTIFICATION_RECORD_STATUSES)
  status?: NotificationRecordStatus;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  recipientMemberId?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}

// `PATCH /notification/rules/:triggerEvent` body — 《接口》§3.10 行2。
import { ArrayNotEmpty, IsArray, IsBoolean, IsIn } from "class-validator";
import {
  NOTIFICATION_AGGREGATION_MODES,
  NOTIFICATION_CHANNEL_NAMES,
  NOTIFICATION_RECIPIENT_ROLES,
} from "../entities/notification-rule.entity";
import type {
  NotificationAggregationMode,
  NotificationChannelName,
  NotificationRecipientRole,
} from "../entities/notification-rule.entity";
import { ApiProperty } from "@nestjs/swagger";

export class UpdateNotificationRuleDto {
  @ApiProperty({ type: String, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(NOTIFICATION_RECIPIENT_ROLES, { each: true })
  recipientRoleScope!: NotificationRecipientRole[];

  @ApiProperty({ type: String, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(NOTIFICATION_CHANNEL_NAMES, { each: true })
  channelsInOrder!: NotificationChannelName[];

  @ApiProperty({ type: Boolean })
  @IsBoolean()
  quietHoursRespected!: boolean;

  @ApiProperty({ enum: NOTIFICATION_AGGREGATION_MODES })
  @IsIn(NOTIFICATION_AGGREGATION_MODES)
  aggregationMode!: NotificationAggregationMode;
}

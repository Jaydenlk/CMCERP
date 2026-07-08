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

export class UpdateNotificationRuleDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(NOTIFICATION_RECIPIENT_ROLES, { each: true })
  recipientRoleScope!: NotificationRecipientRole[];

  @IsArray()
  @ArrayNotEmpty()
  @IsIn(NOTIFICATION_CHANNEL_NAMES, { each: true })
  channelsInOrder!: NotificationChannelName[];

  @IsBoolean()
  quietHoursRespected!: boolean;

  @IsIn(NOTIFICATION_AGGREGATION_MODES)
  aggregationMode!: NotificationAggregationMode;
}

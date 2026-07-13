import type { Provider } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { Member } from "../../org/entities/member.entity";
import { NotificationRecord } from "../entities/notification-record.entity";
import {
  NotificationDeliveryService,
  type NotificationRequiredDeliveryPreparer,
} from "../notification-delivery.service";
import { NotificationRequiredDeliveryExecutor } from "../notification-required-delivery.executor";
import {
  IM_CHANNEL_REGISTRY,
  type ImChannelRegistry,
} from "../channels/im-channel.registry";

class UnusedRequiredDeliveryPreparer
  implements NotificationRequiredDeliveryPreparer
{
  prepareRequiredDeliveries(): Promise<never> {
    throw new Error("all_required is covered by notification persistence tests");
  }
}

export function notificationDeliveryTestProviders(): Provider[] {
  return [
    {
      provide: NotificationDeliveryService,
      useFactory: (
        recordRepo: Repository<NotificationRecord>,
        memberRepo: Repository<Member>,
        bindingRepo: Repository<ImAccountBinding>,
        imChannels: ImChannelRegistry,
      ): NotificationDeliveryService =>
        new NotificationDeliveryService(
          recordRepo,
          memberRepo,
          bindingRepo,
          imChannels,
          undefined,
          {
            email: () => {
              throw new Error("email is not configured in this harness");
            },
            feishu: () => {
              throw new Error("feishu is not configured in this harness");
            },
          },
          new UnusedRequiredDeliveryPreparer(),
        ),
      inject: [
        getRepositoryToken(NotificationRecord),
        getRepositoryToken(Member),
        getRepositoryToken(ImAccountBinding),
        IM_CHANNEL_REGISTRY,
      ],
    },
    {
      provide: NotificationRequiredDeliveryExecutor,
      useValue: { execute: async (): Promise<void> => undefined },
    },
  ];
}

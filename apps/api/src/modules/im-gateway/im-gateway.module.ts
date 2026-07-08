import { Module } from "@nestjs/common";
import { FeishuAdapter } from "./feishu/feishu.adapter";
import { FeishuEventSubscriber } from "./feishu/feishu-event-subscriber";
import { MESSAGE_DEDUP_STORE, RedisMessageDedupStore } from "./message-dedup.store";
import { WecomAdapter } from "./wecom/wecom.adapter";
import { WecomWebhookController } from "./wecom/wecom-webhook.controller";
import { DingtalkAdapter } from "./dingtalk/dingtalk.adapter";
import { DingtalkWebhookController } from "./dingtalk/dingtalk-webhook.controller";

/**
 * `im-gateway/` 模块（多 IM 接入，见《架构》§2.2/§3.1/§3.2）。
 * T08 落地 `feishu/`（长连接事件订阅）；T37 补齐 `dingtalk/`（HTTP 回调兜底，
 * Stream 长连接留 EXT3 真实凭证到位后再接入，见任务卡 STOP 点）与 `wecom/`
 * （HTTP 回调，企微不支持长连接，《架构》§3.1 对比说明）两个子模块的
 * `Controller`/`Provider`。三个渠道各自实现同一个 `ImChannelAdapter` 接口
 * （`im-channel-adapter.interface.ts`），不改动该接口已有导出结构。
 */
@Module({
  controllers: [WecomWebhookController, DingtalkWebhookController],
  providers: [
    FeishuAdapter,
    FeishuEventSubscriber,
    WecomAdapter,
    DingtalkAdapter,
    { provide: MESSAGE_DEDUP_STORE, useClass: RedisMessageDedupStore },
  ],
  exports: [FeishuAdapter, WecomAdapter, DingtalkAdapter],
})
export class ImGatewayModule {}

import { Module } from "@nestjs/common";
import { FeishuAdapter } from "./feishu/feishu.adapter";
import { FeishuEventSubscriber } from "./feishu/feishu-event-subscriber";
import { MESSAGE_DEDUP_STORE, RedisMessageDedupStore } from "./message-dedup.store";

/**
 * `im-gateway/` 模块（多 IM 接入，见《架构》§2.2/§3.1/§3.2）。
 * 本任务（T08）只落地 `feishu/` 子模块；`dingtalk/`/`wecom/` 由后续任务补齐，
 * 届时各自的 `XxxAdapter` 以同样方式加入 `providers`/`exports`，不改动本文件
 * 已有导出结构（`ImChannelAdapter` 接口类型不变，见 `im-channel-adapter.interface.ts`）。
 */
@Module({
  providers: [
    FeishuAdapter,
    FeishuEventSubscriber,
    { provide: MESSAGE_DEDUP_STORE, useClass: RedisMessageDedupStore },
  ],
  exports: [FeishuAdapter],
})
export class ImGatewayModule {}

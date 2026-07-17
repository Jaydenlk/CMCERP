// G64 修复：boot 真 AppModule/TaskSyncModule 的集成测试统一 teardown 收口。
//
// 根因：这些模块经 NotificationModule → ImGatewayModule 无条件注册
//   - FeishuEventSubscriber.onModuleInit() 开真 @larksuiteoapi WSClient 长连接握手，
//     onModuleDestroy 的 wsClient.close() 取消不了 in-flight 握手 → teardown 后异步
//     resolve 打日志 → 进程永不退出（EXIT=124，"Cannot log after tests are done"）。
//   - NotificationRequiredDeliveryRecoveryService / AnnouncementDeliveryRecoveryService
//     的 onApplicationShutdown() 在 clearInterval 后 `await this.active`（等在飞 tick），
//     无超时无取消 → tick 卡住则 app.close()/moduleRef.close() 挂起（G65 生产真 bug，
//     此处仅在测试装配侧绕过，生产侧根治另见 G65）。
//
// 这三个后台服务在集成测试里都不该被真启动（测试不测它们的 IM 事件订阅/后台 recovery），
// 统一 override 成空实现，让 app.init()/close() 干净、进程 EXIT=0。
// **禁止改用 --forceExit 掩盖**（用户红线）。
import { Test, type TestingModule, type TestingModuleBuilder } from "@nestjs/testing";
import type { ModuleMetadata } from "@nestjs/common";
import { FeishuEventSubscriber } from "../src/modules/im-gateway/feishu/feishu-event-subscriber";
import { NotificationRequiredDeliveryRecoveryService } from "../src/modules/notification/notification-required-delivery-recovery.service";
import { AnnouncementDeliveryRecoveryService } from "../src/modules/notification/announcement-delivery/announcement-delivery-recovery.service";

const noopLifecycle = {
  onModuleInit: async (): Promise<void> => {},
  onModuleDestroy: async (): Promise<void> => {},
  onApplicationBootstrap: async (): Promise<void> => {},
  onApplicationShutdown: async (): Promise<void> => {},
};

/**
 * 与 Test.createTestingModule 等价，但预先 override 掉三个会导致 teardown 挂起的后台服务。
 * 返回 TestingModuleBuilder，调用方照常 .compile()，也可继续链式追加自己的 override。
 */
export function createSafeTestingModule(
  metadata: ModuleMetadata,
): TestingModuleBuilder {
  return Test.createTestingModule(metadata)
    .overrideProvider(FeishuEventSubscriber)
    .useValue({ ...noopLifecycle })
    .overrideProvider(NotificationRequiredDeliveryRecoveryService)
    .useValue({ ...noopLifecycle })
    .overrideProvider(AnnouncementDeliveryRecoveryService)
    .useValue({ ...noopLifecycle });
}

export type { TestingModule };

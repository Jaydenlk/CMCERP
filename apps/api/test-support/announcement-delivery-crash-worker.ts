// ANN-2 真进程崩溃测试子进程 — 修复 sol 审计 AUDIT-ANN2-SOL.md §5（[11-1]/[11-3]/
// [11-4]/[11-9] 均为浅测：只在同一 Jest 进程内手改 leaseUntil/nextAttemptAt，
// 从未有真实子进程被 SIGKILL）。
//
// 本文件照抄 `apps/api/test-support/notification-delivery-crash-worker.ts`
// （既有参照实现，`after_effect` 模式）与 `task-sync-crash-worker.ts` 的真崩溃
// 结构：独立 Node 子进程，真连 PostgreSQL，直接 `new` 生产 store/dispatcher
// （ANN-2 的 AnnouncementDeliveryStore/AnnouncementFeishuDispatcher 都是普通
// class，构造函数不依赖 Nest DI 容器，可在子进程内不经 Nest 直接装配，见
// `notification.module.ts` 的 useFactory 装配方式）。
//
// 崩溃点建模："provider（飞书 sendMessage()）已经成功返回，但
// settleSentFeishu() 提交前进程被杀"——这正是 D10 声明的 at-least-once 风险
// 窗口本身。子进程在收到 provider 成功响应、上报 `provider_success` 事件后，
// 返回一个永不 resolve 的 Promise（不调用 settle），等待父进程 SIGKILL。
import "reflect-metadata";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { AnnouncementDeliveryStore } from "../src/modules/notification/announcement-delivery/announcement-delivery.store";
import { AnnouncementFeishuDispatcher } from "../src/modules/notification/announcement-delivery/announcement-feishu.dispatcher";
import type {
  ImChannelAdapter,
  ImTarget,
  MessagePayload,
  SendResult,
} from "../src/modules/im-gateway/im-channel-adapter.interface";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Announcement delivery crash worker requires ${name}`);
  return value;
}

function send(message: Readonly<Record<string, string>>): void {
  if (process.send) process.send(message);
}

/**
 * `sendMessage()` 真实 POST 到父进程持有的本地 HTTP 服务器（模拟飞书
 * provider 副作用发生的那一刻）；成功后上报 `provider_success` 并挂起——
 * 不返回，不调用 `settleSentFeishu()`，模拟"provider 已成功但结算前崩溃"。
 */
class CrashAfterFeishuSuccessAdapter implements ImChannelAdapter {
  constructor(private readonly endpoint: URL) {}

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ imUserId: target.imUserId, text: payload.text }),
    });
    if (!response.ok) throw new Error("Crash worker provider request failed");
    const body: unknown = await response.json();
    const messageId =
      typeof body === "object" && body !== null && "messageId" in body
        ? String((body as Record<string, unknown>).messageId)
        : "unknown";
    send({ event: "provider_success", messageId });
    // 永不 resolve：结算前进程会被父测试 SIGKILL，settleSentFeishu() 永远不会被调用。
    return new Promise<SendResult>(() => undefined);
  }

  async sendCard(): Promise<SendResult> {
    throw new Error("Crash worker does not use sendCard()");
  }

  onEvent(): void {
    /* 崩溃测试不涉及事件接收 */
  }

  verifySignature(): boolean {
    return true;
  }
}

async function main(): Promise<void> {
  const databaseUrl = required("ANN2_CRASH_DATABASE_URL");
  const attemptId = required("ANN2_CRASH_ATTEMPT_ID");
  const endpoint = new URL(required("ANN2_CRASH_FEISHU_ENDPOINT"));

  const dataSource = new DataSource({
    type: "postgres",
    url: databaseUrl,
    entities: [...ALL_ENTITIES],
    synchronize: false,
    logging: false,
  });
  await dataSource.initialize();

  const store = new AnnouncementDeliveryStore(dataSource, {
    claimLeaseSeconds: 30,
    waitingBindingRecheckSeconds: 3_600,
  });
  const dispatcher = new AnnouncementFeishuDispatcher(
    dataSource,
    store,
    new CrashAfterFeishuSuccessAdapter(endpoint),
  );

  send({ event: "ready" });
  // dispatch() 内部 claim → sendMessage()（挂起，见上）→ settle。本调用永不
  // resolve；子进程完全依赖父测试的 SIGKILL 终止，不设自身超时/清理逻辑
  // （对齐参照实现 crash worker 的"崩溃即真崩溃，不优雅退出"语义）。
  await dispatcher.dispatch(attemptId, required("ANN2_CRASH_OWNER_ID"));
}

void main().catch((error: unknown) => {
  send({ event: "fatal", message: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});

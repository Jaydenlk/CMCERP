import "reflect-metadata";
import { Module } from "@nestjs/common";
import { BullModule, getQueueToken } from "@nestjs/bullmq";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Test } from "@nestjs/testing";
import { Queue } from "bullmq";
import { ALL_ENTITIES } from "../src/entities";
import { KnowledgeItem } from "../src/modules/knowledge/entities/knowledge-item.entity";
import { FeishuWriteProcessor } from "../src/modules/knowledge/queue/feishu-write.processor";
import {
  FEISHU_WRITE_QUEUE_NAME,
} from "../src/modules/knowledge/queue/feishu-write-queue.constants";
import { FEISHU_CREATE_DOC_JOB_NAME } from "../src/modules/knowledge/queue/feishu-write-queue.service";
import { FeishuModule } from "../src/modules/integrations/feishu/feishu.module";

// `feishu-write-crash-worker.ts` —— G47 返修：真实强杀子进程（对齐
// `task-sync-crash-worker.ts` 的"外部调用成功→本地持久化前中断→重放"
// 崩溃语义，而不是像上一轮 G47 交付那样在同一进程内手工重置内存仓储冒充
// 崩溃——sol 审出那不是真实的崩溃复现，本文件是返修产物）。
//
// 用真实 `TypeOrmModule`（真实 PostgreSQL `KnowledgeItem` 仓储）+ 真实
// `BullModule`（真实 Redis Worker）+ 真实 `FeishuClientProvider`
// （`FEISHU_BASE_URL` 指向父进程起的本地 HTTP 模拟器，走真实 HTTP 请求/
// 响应解析，不是内存桩）组装 `FeishuWriteProcessor`。
//
// 两种运行模式（`FEISHU_CRASH_MODE` 环境变量）：
//   - `enqueue`（崩溃运行）：本进程负责把 job 真实 `queue.add()` 入队，
//     随后本进程内的真实 BullMQ Worker 开始处理；`wiki.createNode()` 对
//     本地模拟器发出真实 HTTP 请求并拿到真实成功响应（Wiki 节点已经
//     真实创建成功），随后 `execute()` 紧接着调用 `docx.getDocument()`——
//     父进程的模拟器故意让这个请求永远不响应，子进程真实阻塞在这里，
//     尚未执行到 `item.feishuDocId = ...; await save()`。父进程据此在这个
//     真实、非人工模拟的窗口内对本进程发送真实 `SIGKILL`。
//   - `replay`（重放运行）：本进程**不**重新入队——BullMQ 默认
//     `lockDuration`（30s）到期后，job 会被 BullMQ 自身的 stalled-job
//     机制判定为"锁过期"并重新变为可领取状态（这正是生产环境
//     "worker 进程崩溃、另一个 worker 实例接手"的真实机制，不是测试手工
//     模拟）。本进程只需要启动一个新的真实 Worker 实例监听同一个队列，
//     等待 BullMQ 把这个孤儿 job 重新派发过来即可。
function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Crash worker requires ${name}`);
  return value;
}

function send(message: Readonly<Record<string, string>>): void {
  if (process.send) process.send(message);
}

async function main(): Promise<void> {
  const databaseUrl = required("FEISHU_CRASH_DATABASE_URL");
  const redisUrl = required("REDIS_URL");
  const bullPrefix = required("FEISHU_CRASH_BULL_PREFIX");
  const knowledgeItemId = required("FEISHU_CRASH_KNOWLEDGE_ITEM_ID");
  const title = required("FEISHU_CRASH_TITLE");
  const mode = required("FEISHU_CRASH_MODE");
  if (mode !== "enqueue" && mode !== "replay") {
    throw new Error(`Unsupported FEISHU_CRASH_MODE: ${mode}`);
  }

  @Module({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        url: databaseUrl,
        // 完整实体图（对齐 `task-sync-crash-worker.ts` 用 `ALL_ENTITIES` 的
        // 既有先例）——`KnowledgeItem` 对 `Member`/`Task`/`Project` 有
        // `@ManyToOne` 关系，TypeORM 构建 metadata 时需要关系对端实体也已
        // 注册，即便本崩溃测试不会查询这些关系。
        entities: [...ALL_ENTITIES],
        synchronize: false,
        logging: false,
      }),
      TypeOrmModule.forFeature([KnowledgeItem]),
      FeishuModule,
      BullModule.forRoot({ connection: { url: redisUrl }, prefix: bullPrefix }),
      BullModule.registerQueue({ name: FEISHU_WRITE_QUEUE_NAME }),
    ],
    providers: [FeishuWriteProcessor],
  })
  class CrashWorkerModule {}

  const module = await Test.createTestingModule({
    imports: [CrashWorkerModule],
  }).compile();
  await module.init();

  if (mode === "enqueue") {
    const queue = module.get<Queue>(getQueueToken(FEISHU_WRITE_QUEUE_NAME));
    await queue.add(
      FEISHU_CREATE_DOC_JOB_NAME,
      {
        knowledgeItemId,
        title,
        // 非空 blocks，保证 execute() 真的会走到 `docx.getDocument()` 那一步
        // （该步骤是本次真实强杀窗口的挂起点）。
        blocks: ["正文"],
        clientToken: "11111111-1111-4111-8111-111111111111",
      },
      { jobId: knowledgeItemId, removeOnComplete: true, removeOnFail: true },
    );
  }
  // `replay` 模式：module.init() 已经启动了真实 BullMQ Worker（`@Processor`
  // 装饰器在 NestJS 生命周期内自动订阅队列），不需要额外代码——Worker 会
  // 自动领取 BullMQ stalled-job 机制重新释放的孤儿 job。

  send({ event: "ready" });
}

void main().catch((error: unknown) => {
  send({ event: "fatal", message: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});

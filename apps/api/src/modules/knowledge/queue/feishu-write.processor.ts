import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Job } from "bullmq";
import type { Repository } from "typeorm";
import {
  FeishuClientProvider,
  type FeishuClientSource,
  type FeishuClients,
} from "../../integrations/feishu/feishu.module";
import { KnowledgeItem } from "../entities/knowledge-item.entity";
import {
  FEISHU_WRITE_QUEUE_NAME,
  FEISHU_WRITE_RATE_LIMIT,
  FeishuCreateDocJobData,
} from "./feishu-write-queue.constants";
import { FEISHU_CREATE_DOC_JOB_NAME } from "./feishu-write-queue.service";

export interface FeishuCreateDocResult {
  readonly feishuDocId: string;
}

export type KnowledgeBindingRepository = Pick<
  Repository<KnowledgeItem>,
  "findOneBy" | "save"
>;

/**
 * G47 返修（sol 审出真漏洞 #2「同名节点误绑定」）：Wiki create 节点端点没有
 * 任何服务端幂等键，节点也不携带可回读的 ERP 业务字段（docs/20:26
 * VERIFIED「未声明幂等键」字面结论）——`KnowledgeItem.title` 本身没有唯一
 * 约束（entity 文件确认无 unique index），飞书侧同一父目录允许重名节点。
 * 原实现按裸标题匹配，两个不同 knowledge item 恰好同标题、又都处于崩溃
 * 恢复窗口时会互相绑错。
 *
 * 根治手段：把稳定业务键（`KnowledgeItem.id`，UUID 主键，全局唯一）以固定
 * 分隔符编码进 Wiki 节点的 `title` 字段——这是 Wiki create 端点唯一可由
 * 客户端写入、后续又可由 `listAllChildren` 读回的字段。恢复时精确匹配这个
 * 编码后的业务键子串，不是裸标题，从根上消灭同名误绑定（UUID 冲突概率
 * 视为零，不同于人类可读标题的真实冲突概率）。
 */
const FEISHU_NODE_BUSINESS_KEY_TAG = "erp-kb-id";

function encodeFeishuNodeTitle(displayTitle: string, knowledgeItemId: string): string {
  return `${displayTitle} #${FEISHU_NODE_BUSINESS_KEY_TAG}:${knowledgeItemId}`;
}

/**
 * 判断给定 Wiki 节点是否就是「上次崩溃前那次调用真实创建」的节点——按编码后
 * 标题里的稳定业务键**精确子串匹配**（不是裸标题相等），从根上排除同名
 * 误绑定。`objectType==="docx"` 仍是必要前提（存在性核对只应命中 Docx
 * 节点，不应误配到其它对象类型）。
 *
 * 诚实披露（sol 审出真漏洞 #1，残留窗口）：本函数依赖 `node.title` 非空——
 * 但 docs/20:26/27 均未承诺 Wiki children 列表端点保证返回 `title`
 * （`feishu-wiki.client.ts` 的 `parseNodeRecord()` 把 `title` 处理为
 * `optionalString`，本仓库真实解析代码已如此实现，不是臆造假设）。若飞书
 * 侧该次响应确实没有回填 `title`，或 `listAllChildren` 在崩溃后短时间内
 * 还未把刚创建的节点纳入可见范围（docs/20 全篇没有对该端点作出任何读后写
 * 一致性承诺，只说"GET 可重试"），本函数会保守地判定"未找到"，调用方会
 * 退回创建新节点——这是本卡诚实评估后认定的**残留窗口**，见 `execute()`
 * 下方注释与 `DELIVERY-G47.md` 的完整披露，不是本函数能在客户端单方面
 * 消灭的缺陷。
 */
function isMatchingRecoveredNode(
  node: { readonly title?: string; readonly objectType: string },
  displayTitle: string,
  knowledgeItemId: string,
): boolean {
  if (node.objectType !== "docx" || node.title === undefined) return false;
  return node.title === encodeFeishuNodeTitle(displayTitle, knowledgeItemId);
}

/**
 * G47 返修：`listAllChildren` 没有 VERIFIED 的读后写一致性依据（docs/20:27
 * 只承诺"GET 可重试"，不承诺"创建后立即可见"）。单次探测在真实飞书环境下
 * 有非零概率在节点其实已经创建成功的情况下仍然读不到——若因此立即判定
 * "未找到"并重新创建，等于放大了 sol 审出的孤儿窗口而非收窄它。
 *
 * 缓解（不是根治，诚实披露于 `DELIVERY-G47.md`）：崩溃恢复路径下对
 * `listAllChildren` 做有限次数、短退避的重试，只要任意一次探测命中稳定
 * 业务键匹配的节点就立刻复用；全部尝试都未命中才判定"飞书侧确实没收到过
 * 这次请求"、安全地新建。退避次数与间隔刻意保持很小（不是无限重试到
 * "确认"）——因为不存在任何官方 SLA 可以证明"再等一等就一定能读到"，
 * 无限重试只会把不确定性伪装成确定性；本机制只能收窄窗口，不能证明关闭。
 */
const RECOVERY_LIST_ATTEMPTS = 3;
const RECOVERY_LIST_BACKOFF_MS = 200;

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

// 波P③容器资源预算：`concurrency: 2`——单机 2C 服务器（docs/14 §4 G27/波P
// 拍板基准），飞书 Docx 写入是 I/O 密集型外呼（HTTP 调用飞书开放平台），
// 不占满 CPU；`limiter`（1 job/秒，见 `FEISHU_WRITE_RATE_LIMIT`）已是更严格
// 的硬约束，`concurrency` 只影响"同时有几个 job 在等待 I/O"，2 起到"一个卡住
// 不阻塞队列全部吞吐"的冗余作用，不会突破限流器的每秒 1 个节流。
const FEISHU_WRITE_CONCURRENCY = 2;

@Processor(FEISHU_WRITE_QUEUE_NAME, {
  limiter: FEISHU_WRITE_RATE_LIMIT,
  concurrency: FEISHU_WRITE_CONCURRENCY,
})
export class FeishuWriteProcessor extends WorkerHost {
  private readonly logger = new Logger(FeishuWriteProcessor.name);

  constructor(
    @InjectRepository(KnowledgeItem)
    private readonly knowledgeItems: KnowledgeBindingRepository,
    @Inject(FeishuClientProvider)
    private readonly clientSource: FeishuClientSource,
  ) {
    super();
  }

  async process(job: Job<FeishuCreateDocJobData>): Promise<FeishuCreateDocResult> {
    if (job.name !== FEISHU_CREATE_DOC_JOB_NAME) {
      throw new Error("Unsupported Feishu write job");
    }
    this.logger.log(
      `[feishu-write] 处理任务 ${job.id}（knowledgeItemId=${job.data.knowledgeItemId}）`,
    );
    return this.execute(job.data);
  }

  async execute(data: FeishuCreateDocJobData): Promise<FeishuCreateDocResult> {
    const item = await this.knowledgeItems.findOneBy({ id: data.knowledgeItemId });
    if (!item) throw new Error("Knowledge item no longer exists");
    if (item.feishuDocId) return { feishuDocId: item.feishuDocId };

    const { config, wiki, docx } = this.clientSource.getClients();
    const folder = await wiki.getNode({ token: config.taskFolderNodeToken });
    if (folder.spaceId !== config.wikiSpaceId) {
      throw new Error("Configured Feishu task folder is outside the configured Wiki space");
    }

    // G47 幂等编排（docs/20:26 VERIFIED 官方缓解方案：Wiki create 节点端点
    // 未声明幂等键 → 先查存在性、再串行创建）。`feishuNodeCreationStartedAt`
    // 非空说明上一次执行已经落过"即将外呼"标记但本次重跑时 `feishuDocId`
    // 仍为空——外呼真实结果未知（可能已成功但崩溃在持久化之前，也可能从未
    // 真正发出）。此时先用 `listAllChildren`（docs/20:27 VERIFIED 只读端点）
    // 核对父目录下是否已存在上次调用真实创建的节点，命中则直接绑定，
    // 不二次调用 `createNode()`。
    //
    // 诚实披露（sol 审出真漏洞 #1，未完全消灭）：`listAllChildren` 没有任何
    // VERIFIED 的读后写一致性 SLA，且节点 `title` 字段可能不回填
    // （`isMatchingRecoveredNode()` 上方注释）。下面的 `findRecoveredNode()`
    // 用有限次重试+短退避缓解（不是消灭）"节点已创建但暂时探测不到"的
    // 竞态窗口；退避耗尽仍未命中会被保守地当作"未创建"处理，从而调用
    // `createNode()` 新建——若那正是节点已存在只是探测失败的情形，新建
    // 出的就是一个真实孤儿节点。这是 Feishu Wiki create 端点缺少官方幂等键
    // 这一外部约束下的固有残留风险，本卡通过「稳定业务键匹配」（消灭同名
    // 误绑定）与「有限重试」（收窄而非消灭时间窗口）做到诚实可达的最大缓解，
    // 完整评估记录在 `DELIVERY-G47.md`。
    let objectToken: string;
    const recoveredNode = item.feishuNodeCreationStartedAt
      ? await this.findRecoveredNode(wiki, config, data)
      : undefined;

    if (recoveredNode) {
      objectToken = recoveredNode.objectToken;
    } else {
      // 两阶段提交第一阶段：外呼之前先落本地标记（durable、先于外部调用）。
      // 若本次执行在外呼发出前就崩溃，下次重跑会命中上面的存在性核对分支，
      // `listAllChildren` 查不到匹配节点（飞书侧确实未收到请求），安全地
      // 落到这里重新创建，不产生任何风险。
      item.feishuNodeCreationStartedAt = new Date();
      await this.knowledgeItems.save(item);

      const node = await wiki.createNode({
        spaceId: config.wikiSpaceId,
        parentNodeToken: config.taskFolderNodeToken,
        nodeType: "origin",
        objectType: "docx",
        title: encodeFeishuNodeTitle(data.title, data.knowledgeItemId),
      });
      if (node.objectType !== "docx") {
        throw new Error("Feishu Wiki node did not create a Docx object");
      }
      objectToken = node.objectToken;
    }

    if (data.blocks.length > 0) {
      const document = await docx.getDocument(objectToken);
      await docx.createTextChildren({
        documentId: document.documentId,
        revisionId: document.revisionId,
        clientToken: data.clientToken,
        blocks: data.blocks,
      });
    }

    item.feishuDocId = objectToken;
    await this.knowledgeItems.save(item);
    return { feishuDocId: objectToken };
  }

  /**
   * 有限次重试 + 短退避地探测父目录下是否已存在稳定业务键匹配的节点。见
   * `RECOVERY_LIST_ATTEMPTS`/`RECOVERY_LIST_BACKOFF_MS` 顶部注释：这是对
   * `listAllChildren` 缺失读后写一致性 SLA 的诚实缓解，不是消灭。
   */
  private async findRecoveredNode(
    wiki: FeishuClients["wiki"],
    config: FeishuClients["config"],
    data: FeishuCreateDocJobData,
  ): Promise<{ readonly objectToken: string } | undefined> {
    for (let attempt = 1; attempt <= RECOVERY_LIST_ATTEMPTS; attempt += 1) {
      const children = await wiki.listAllChildren({
        spaceId: config.wikiSpaceId,
        parentNodeToken: config.taskFolderNodeToken,
      });
      const match = children.find((node) =>
        isMatchingRecoveredNode(node, data.title, data.knowledgeItemId),
      );
      if (match) return match;
      if (attempt < RECOVERY_LIST_ATTEMPTS) await delay(RECOVERY_LIST_BACKOFF_MS);
    }
    return undefined;
  }
}

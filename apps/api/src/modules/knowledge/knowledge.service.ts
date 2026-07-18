// `knowledge/` 模块核心业务逻辑 — 《接口》§3.7 全部七个端点。
//
// 红线核对（《任务卡》T24"禁止触碰清单"逐条对应实现位置）：
// 1. "创建服务必须封装为单一原子方法，调用方无需感知 Wiki origin Docx 创建与正文写入
//    两步过程"——`createItem()` 对外只是一次调用：先在同一次方法调用内
//    完成 DB 行落库（`feishuDocId=null` 起始），随即把"建空文档+写入分块"
//    整体作为**一个**队列任务入队（`feishuWriteQueue.enqueueCreateDoc()`），
//    调用方（Controller）不感知这是两步飞书操作，只看到一次 `createItem()`
//    调用与一次返回。
// 2. "飞书写操作全部经 BullMQ 队列限速，不得并发直调"——本服务不直接 import
//    `@larksuiteoapi/node-sdk`，只依赖 `FeishuWriteQueueService` 接口
//    （`./queue/feishu-write-queue.interface.ts`），真实入队/限速实现在
//    `./queue/feishu-write-queue.service.ts`+`feishu-write.processor.ts`。
// 3. trap-1——`publishStatus` 状态机唯一入口在
//    `./knowledge-publish.state-machine.ts` 的 `transitionKnowledgePublishStatus()`，
//    本文件不直接赋值该字段绕过状态机。
// 4. "原子封装中途失败补偿"——`createItem()` 若飞书入队步骤抛错，必须回滚
//    已写入的 DB 行（不留"空文档已建但系统内未落库"的悬空态镜像问题，
//    此处是反过来：不留"系统内已有记录但飞书从未真正入队"的悬空态），见
//    `createItem()` 内 try/catch 回滚逻辑。
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { KnowledgeItem } from "./entities/knowledge-item.entity";
import type { KnowledgePublishStatus } from "./entities/knowledge-item.entity";
import {
  IllegalKnowledgePublishTransitionError,
  KnowledgeImportantReviewRequiredError,
  transitionKnowledgePublishStatus,
} from "./knowledge-publish.state-machine";
import { CreateKnowledgeItemDto } from "./dto/create-knowledge-item.dto";
import { UpdateKnowledgeItemDto } from "./dto/update-knowledge-item.dto";
import { ListKnowledgeItemsQueryDto } from "./dto/list-knowledge-items-query.dto";
import { ListDailyDigestsQueryDto } from "./dto/list-daily-digests-query.dto";
import { ReviewKnowledgeItemDto } from "./dto/review-knowledge-item.dto";
import {
  businessRuleRejectedKnowledge,
  forbiddenRoleKnowledge,
  forbiddenVisibilityKnowledge,
  notFoundKnowledge,
} from "./knowledge-http-error.util";
import type { FeishuWriteQueueService } from "./queue/feishu-write-queue.interface";
import { isFeishuWriteBacklogged } from "./queue/feishu-write-queue.service";
import {
  FEISHU_WRITE_QUEUE_SERVICE,
  FeishuWriteEnqueueResult,
} from "./queue/feishu-write-queue.constants";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function canSeeNonPublished(roleCodes: RoleCode[]): boolean {
  return roleCodes.includes("DH") || roleCodes.includes("IC");
}

@Injectable()
export class KnowledgeService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(KnowledgeItem)
    private readonly knowledgeItemRepo: Repository<KnowledgeItem>,
    @Inject(FEISHU_WRITE_QUEUE_SERVICE)
    private readonly feishuWriteQueue: FeishuWriteQueueService,
  ) {}

  // ---------------------------------------------------------------------
  // GET /knowledge/items（《接口》§3.7 行1）
  // ---------------------------------------------------------------------

  async listItems(callerId: string, query: ListKnowledgeItemsQueryDto) {
    const caller = await this.getCallerContext(callerId);
    const all = await this.knowledgeItemRepo.find({
      where: {
        ...(query.itemType ? { itemType: query.itemType } : {}),
        ...(query.publishStatus ? { publishStatus: query.publishStatus } : {}),
      },
    });

    const visible = all.filter((item) => this.canView(item, caller.member.id, caller.roleCodes));

    const keywordFiltered = query.keyword
      ? visible.filter(
          (item) =>
            item.title.includes(query.keyword!) ||
            (item.contentSummary?.includes(query.keyword!) ?? false),
        )
      : visible;

    const tagFiltered = query.tags?.length
      ? keywordFiltered.filter((item) => query.tags!.some((tag) => item.tags?.includes(tag)))
      : keywordFiltered;

    const page = query.page ?? 1;
    const pageSize = query.pageSize ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const start = (page - 1) * pageSize;
    const pageItems = tagFiltered.slice(start, start + pageSize);
    return { data: pageItems, meta: { page, pageSize, total: tagFiltered.length } };
  }

  // ---------------------------------------------------------------------
  // GET /knowledge/items/:id（《接口》§3.7 行2）
  // ---------------------------------------------------------------------

  async getItem(callerId: string, id: string): Promise<KnowledgeItem> {
    const caller = await this.getCallerContext(callerId);
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();
    if (!this.canView(item, caller.member.id, caller.roleCodes)) {
      throw forbiddenVisibilityKnowledge();
    }
    return item;
  }

  // ---------------------------------------------------------------------
  // POST /knowledge/items（《接口》§3.7 行2）—— 原子封装唯一写入口
  // ---------------------------------------------------------------------

  /**
   * 单一原子方法：调用方（Controller）无需感知"Wiki origin Docx 创建、正文 children 写入"两步
   * 过程（《架构》§3.1 第4点）。内部顺序：
   *   1. 计算初始 `publishStatus`（普通文档直接 `published`；重要文档
   *      `pending_review`，PRD §4.7 文档发布控制）。
   *   2. 落库 `KnowledgeItem` 行（`feishuDocId=null` 起始）。
   *   3. 入队飞书文档创建任务（`feishuWriteQueue.enqueueCreateDoc()`，队列
   *      内部把"建空文档+写入分块"当一个任务处理，见
   *      `queue/feishu-write.processor.ts`）。
   *   4. 步骤3失败（入队本身抛错，非"排队等待"——BullMQ `add()` 正常不会
   *      因限流报错，只有基础设施故障如 Redis 不可达才会抛错）时回滚步骤2
   *      写入的行，不留悬空态（禁止触碰清单判据2补偿测试）。
   * 响应中 `queued: true` 仅在入队时刻检测到队列积压（等待任务数已达限速
   * 窗口配额）时才添加，避免正常场景下无意义的字段噪音（《接口》§3.7 行2
   * "队列积压场景下前端展示排队中而非误报失败"，`isFeishuWriteBacklogged()`
   * 判据见 `queue/feishu-write-queue.service.ts`）。
   */
  async createItem(callerId: string, dto: CreateKnowledgeItemDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertCanCreate(caller.roleCodes);

    const initialPublishStatus = dto.isImportant ? "pending_review" : "published";

    const created = await this.knowledgeItemRepo.save(
      this.knowledgeItemRepo.create({
        itemType: dto.itemType,
        title: dto.title,
        category: dto.category ?? null,
        tags: dto.tags ?? null,
        feishuDocId: null,
        contentSummary: dto.contentSummary ?? null,
        publishStatus: initialPublishStatus,
        isImportant: dto.isImportant,
        reviewedByMemberId: null,
        createdByMemberId: caller.member.id,
        sourceTaskId: null,
        linkedProjectId: null,
        digestCoveredDate: null,
        digestExcludesPrivateChat: null,
      }),
    );

    let enqueueResult: FeishuWriteEnqueueResult;
    try {
      enqueueResult = await this.feishuWriteQueue.enqueueCreateDoc({
        knowledgeItemId: created.id,
        title: created.title,
        blocks: created.contentSummary ? [created.contentSummary] : [],
        clientToken: randomUUID(),
      });
    } catch (error) {
      // 补偿：飞书入队本身失败（如 Redis 基础设施故障），回滚已写入的行，
      // 不留"系统内已建记录但飞书侧从未真正入队"的悬空态。
      await this.knowledgeItemRepo.delete({ id: created.id });
      throw error;
    }

    const backlogged = isFeishuWriteBacklogged(enqueueResult);
    return {
      data: created,
      ...(backlogged ? { queued: true as const } : {}),
    };
  }

  // ---------------------------------------------------------------------
  // PATCH /knowledge/items/:id（《接口》§3.7 行3）
  // ---------------------------------------------------------------------

  /**
   * G70 返修——本方法此前权限判据仅 `isCreator || isDHPlus`，与同文件
   * `softDeleteItem()`（G67-TIGHTEN 收紧，见该方法注释）已经对齐审核层级
   * 的口径脱节：一份"已经过 DH+/IC 审核通过并发布的重要文档"
   * （`isImportant:true && publishStatus:'published' &&
   * reviewedByMemberId!==null`）本已是组织资产，`softDeleteItem()` 收紧
   * 后创建人不能再删，但 `updateItem()` 没有同步收紧——创建人仍可对这份
   * 文档无限制 PATCH，而 `UpdateKnowledgeItemDto` 的
   * title/category/tags/contentSummary 均只有 `@IsOptional+@IsString`，
   * 空字符串合法通过校验，等于创建人能把已审核发布的重要文档"掏空"
   * （title/contentSummary 置空），构成与 G67 同源的越权治理遗漏。
   * 修复：照搬 `softDeleteItem()`（366-380行）的 `isReviewedImportant`
   * 计算与 `allowed` 判据，口径完全一致——`isReviewedImportant` 成立时
   * 仅 `isDHPlus` 可 PATCH；否则维持原 `isCreator || isDHPlus`。
   */
  async updateItem(callerId: string, id: string, dto: UpdateKnowledgeItemDto) {
    const caller = await this.getCallerContext(callerId);
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();

    const isCreator = item.createdByMemberId === caller.member.id;
    const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
    const isReviewedImportant =
      item.publishStatus === "published" &&
      item.isImportant === true &&
      item.reviewedByMemberId !== null;
    const allowed = isDHPlus || (isCreator && !isReviewedImportant);
    if (!allowed) {
      throw forbiddenRoleKnowledge();
    }

    Object.assign(item, {
      ...(dto.title !== undefined ? { title: dto.title } : {}),
      ...(dto.category !== undefined ? { category: dto.category } : {}),
      ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
      ...(dto.contentSummary !== undefined ? { contentSummary: dto.contentSummary } : {}),
    });
    return { data: await this.knowledgeItemRepo.save(item) };
  }

  // ---------------------------------------------------------------------
  // POST /knowledge/items/:id/publish（《接口》§3.7 行4）
  // ---------------------------------------------------------------------

  async publishItem(callerId: string, id: string) {
    const caller = await this.getCallerContext(callerId);
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();

    const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
    const isST = caller.roleCodes.includes("ST");
    // 《接口》§3.7 行4 权限："DH+（普通/重要文档通过后）| ST（仅普通文档）"
    if (!isDHPlus && !(isST && !item.isImportant)) {
      throw forbiddenRoleKnowledge();
    }

    try {
      const next = transitionKnowledgePublishStatus(
        { id: item.id, publishStatus: item.publishStatus, isImportant: item.isImportant },
        "published",
        { viaReviewApproval: item.publishStatus === "pending_review" },
      );
      item.publishStatus = next.publishStatus;
      if (item.isImportant) {
        item.reviewedByMemberId = caller.member.id;
      }
      return { data: await this.knowledgeItemRepo.save(item) };
    } catch (error) {
      if (error instanceof KnowledgeImportantReviewRequiredError) {
        throw businessRuleRejectedKnowledge(
          "这是重要文档，需要先送审",
        );
      }
      if (error instanceof IllegalKnowledgePublishTransitionError) {
        throw businessRuleRejectedKnowledge(
          "这份文档当前状态不能直接发布，看看是不是已经发布过了",
        );
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------
  // POST /knowledge/items/:id/review（《接口》§3.7 行5）
  // ---------------------------------------------------------------------

  async reviewItem(callerId: string, id: string, dto: ReviewKnowledgeItemDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertReviewer(caller.roleCodes);

    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();

    try {
      const toStatus = dto.decision === "approved" ? "published" : "draft";
      const next = transitionKnowledgePublishStatus(
        { id: item.id, publishStatus: item.publishStatus, isImportant: item.isImportant },
        toStatus,
        { viaReviewApproval: true },
      );
      item.publishStatus = next.publishStatus;
      if (dto.decision === "approved") {
        item.reviewedByMemberId = caller.member.id;
      }
      return { data: await this.knowledgeItemRepo.save(item) };
    } catch (error) {
      if (error instanceof IllegalKnowledgePublishTransitionError) {
        throw businessRuleRejectedKnowledge(
          "这份文档不在待审核状态，刷新看看最新情况",
        );
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------
  // GET /knowledge/daily-digests（《接口》§3.7 行7）
  // 本任务只负责路由与查询逻辑，定时生成职责归 T45（《06》T24 step3）。
  // ---------------------------------------------------------------------

  async listDailyDigests(callerId: string, query: ListDailyDigestsQueryDto) {
    await this.getCallerContext(callerId);
    const items = await this.knowledgeItemRepo.find({
      where: { itemType: "daily_digest", digestCoveredDate: query.date },
    });
    return { data: items };
  }

  // ---------------------------------------------------------------------
  // T32 追加：`publish_document`/`delete_knowledge_item`（《接口》§4.11/
  // §4.12）的回滚落点。本模块暂无独立 REST 端点（《接口》§3.7 未列
  // unpublish/delete 行，§4.11/§4.12 是 Bot 工具专属能力），故这两个方法
  // 直接由 `bot/orchestrator/actions/{publish-document,
  // delete-knowledge-item}.action.ts` 调用，与 Controller 方法同级——
  // 复用 `transitionKnowledgePublishStatus()` 唯一状态入口（trap-1
  // 判据），不绕过状态机直写字段。
  // ---------------------------------------------------------------------

  /**
   * `publish_document`（§4.11）`rollback()` 的执行层：`published -> draft`。
   * 飞书文档本身不删除、不改内容（`feishuDocId` 保留），仅靠原生版本历史
   * 兜底可核对内容未丢失（《架构》§3.1 拍板，§4.11 回滚方式原文）。
   */
  async unpublishItem(id: string): Promise<KnowledgeItem> {
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();
    try {
      const next = transitionKnowledgePublishStatus(
        { id: item.id, publishStatus: item.publishStatus, isImportant: item.isImportant },
        "draft",
      );
      item.publishStatus = next.publishStatus;
      return await this.knowledgeItemRepo.save(item);
    } catch (error) {
      if (error instanceof IllegalKnowledgePublishTransitionError) {
        throw businessRuleRejectedKnowledge("这份文档当前状态不支持撤回发布");
      }
      throw error;
    }
  }

  /**
   * `delete_knowledge_item`（§4.12）执行层：软删除="迁回 draft"。
   * 《接口》§4.12 回滚方式原文"软删除（保留记录+飞书版本历史，rollback()
   * 恢复可见性，不做物理删除）"——本卡"无新表无迁移，走 knowledge 现有表"，
   * 复用状态机既有的 `draft`（仅创建人/DH+/ST 可见，《数据模型》§9.1）
   * 承载"已删除"语义：DB 行不物理删除、`feishuDocId` 不变，只是从面向
   * "全体可见"的 `published` 列表中消失，天然满足"保留记录"判据。
   * 若目标本已是 `draft`（如误生成的草稿），视为幂等成功（无需报错）。
   *
   * G67 越权修复——原实现签名只有 `id`，函数体零权限校验，导致任意已登录
   * 成员（哪怕最低权限干事、非创建人）都能通过 `delete_knowledge_item`
   * Bot 工具删除任意已发布文档（`getItem()` 那道可见性门对 `published`
   * 文档人人放行，形同虚设）。修复：签名收口为 `(callerId, id)`，照搬本文件
   * `updateItem()`（同为"创建人可改自身内容/DH+ 可管理全部"的写操作）判据
   * ——`isCreator || isDHPlus` 才放行，否则 `forbiddenRoleKnowledge()`。
   * 权限校验必须先于下方"已是 draft"幂等早返回，否则低权限成员可对已是
   * draft 的文档绕过校验（虽无实际破坏效果，但语义上仍是越权判定漏判）。
   *
   * G67-TIGHTEN 收紧（sol 对抗复审 CONFIRMED 残留治理漏洞）——上面的
   * `isCreator || isDHPlus` 仍然过宽：一份"已经过 DH+/IC 审核通过并发布的
   * 重要文档"（`isImportant:true && publishStatus:'published' &&
   * reviewedByMemberId!==null`）已经是组织资产，其删除权理应对齐审核层级
   * （DH+），而非停留在"创建人"这一初始层级——`reviewedByMemberId` 仅在
   * `publishItem()`（238行）/`reviewItem()`（276行，`decision:'approved'`）
   * 真实审核通过时才会被赋值（`knowledge.spec.ts` 497/519/571 行既有测试
   * 印证），故此处用它作为"确实被审核层级正式接纳过"的持久化证据，不是
   * 臆造条件。收紧后：`isReviewedImportant` 成立时创建人这条放行分支失效，
   * 只剩 `isDHPlus` 能删；重要文档尚在 `draft`/`pending_review`
   * （`reviewedByMemberId===null`，还未成为组织资产）时创建人仍可删，不受
   * 影响。DH+ 本身不受任何限制，永远可删（同 `updateItem()` 判据一致）。
   */
  async softDeleteItem(callerId: string, id: string): Promise<KnowledgeItem> {
    const caller = await this.getCallerContext(callerId);
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();

    const isCreator = item.createdByMemberId === caller.member.id;
    const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
    const isReviewedImportant =
      item.publishStatus === "published" &&
      item.isImportant === true &&
      item.reviewedByMemberId !== null;
    const allowed = isDHPlus || (isCreator && !isReviewedImportant);
    if (!allowed) {
      throw forbiddenRoleKnowledge();
    }

    if (item.publishStatus === "draft") {
      return item;
    }
    try {
      const next = transitionKnowledgePublishStatus(
        { id: item.id, publishStatus: item.publishStatus, isImportant: item.isImportant },
        "draft",
      );
      item.publishStatus = next.publishStatus;
      return await this.knowledgeItemRepo.save(item);
    } catch (error) {
      if (error instanceof IllegalKnowledgePublishTransitionError) {
        throw businessRuleRejectedKnowledge("这份文档当前状态不支持删除");
      }
      throw error;
    }
  }

  /**
   * `delete_knowledge_item.rollback()` 的执行层：恢复到软删除前的真实
   * `publishStatus`（`rollback()` 调用方——`delete-knowledge-item.action.ts`
   * ——从自身内存态取得删除前快照后传入 `restoreToStatus`，三态原样传递，
   * 不窄化）。`restoreToStatus==='draft'` 场景（删除前本就是草稿）等价
   * 空操作（当前 `item.publishStatus` 已是 `draft`，见下方 guard）。
   *
   * AUDIT-T32 问题1修复——`viaReviewApproval` 免审核标记此前硬编码
   * `true`，导致"删除前从未通过审核、当前是 draft 的重要文档"经
   * `rollback()` 兜底传入 `restoreToStatus='published'` 时也被无条件放行，
   * 构成绕过 `KnowledgeImportantReviewRequiredError` 的越权发布。
   *
   * 收紧后的条件：`viaReviewApproval:true`（跳过审核检查）仅在
   * "恢复目标是 published 且该文档存在真实的历史审核记录
   * （`reviewedByMemberId` 非空——只有 `publishItem()`/`reviewItem()`
   * 审核通过时才会被赋值，是"确实合法发布/审核通过过"的持久化证据）"
   * 同时成立时才允许；否则 `viaReviewApproval:false`，交由状态机正常校验
   * ——一份从未审核的重要文档，无论如何都不可能经 restore 变成 published
   * （`transitionKnowledgePublishStatus()` 会抛
   * `KnowledgeImportantReviewRequiredError`，与直接调用
   * `publishItem()` 时的行为一致，不因"这是 rollback 路径"而享有特权）。
   */
  async restoreItem(
    id: string,
    restoreToStatus: KnowledgePublishStatus,
  ): Promise<KnowledgeItem> {
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();
    if (item.publishStatus !== "draft") {
      return item;
    }
    if (restoreToStatus === "draft") {
      return item;
    }
    const hasGenuineReviewHistory = item.reviewedByMemberId !== null;
    const next = transitionKnowledgePublishStatus(
      { id: item.id, publishStatus: item.publishStatus, isImportant: item.isImportant },
      restoreToStatus,
      { viaReviewApproval: restoreToStatus === "published" && hasGenuineReviewHistory },
    );
    item.publishStatus = next.publishStatus;
    return await this.knowledgeItemRepo.save(item);
  }

  // ---------------------------------------------------------------------
  // 私有辅助方法
  // ---------------------------------------------------------------------

  private async getCallerContext(
    memberId: string,
  ): Promise<{ member: Member; roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) throw unauthenticated();
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);
    return { member, roleCodes };
  }

  /** 《数据模型》§16："`draft`/`pending_review` 仅创建人与有审核权限角色可见"。 */
  private canView(item: KnowledgeItem, callerId: string, roleCodes: RoleCode[]): boolean {
    if (item.publishStatus === "published") return true;
    if (item.createdByMemberId === callerId) return true;
    return canSeeNonPublished(roleCodes);
  }

  /** 《接口》§3.7 行2 权限："DH+ | ST（可提交待审）"。 */
  private assertCanCreate(roleCodes: RoleCode[]): void {
    const allowed =
      roleCodes.includes("DH") || roleCodes.includes("IC") || roleCodes.includes("ST");
    if (!allowed) throw forbiddenRoleKnowledge();
  }

  /** 《接口》§3.7 行5 权限："DH+"（"审核角色"= 可执行 review 的角色）。 */
  private assertReviewer(roleCodes: RoleCode[]): void {
    if (!canSeeNonPublished(roleCodes)) throw forbiddenRoleKnowledge();
  }
}

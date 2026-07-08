// `knowledge/` 模块核心业务逻辑 — 《接口》§3.7 全部七个端点。
//
// 红线核对（《任务卡》T24"禁止触碰清单"逐条对应实现位置）：
// 1. "创建服务必须封装为单一原子方法，调用方无需感知先建空文档再逐块写入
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
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { KnowledgeItem } from "./entities/knowledge-item.entity";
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
   * 单一原子方法：调用方（Controller）无需感知"先建空文档、再逐块写入"两步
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

  async updateItem(callerId: string, id: string, dto: UpdateKnowledgeItemDto) {
    const caller = await this.getCallerContext(callerId);
    const item = await this.knowledgeItemRepo.findOneBy({ id });
    if (!item) throw notFoundKnowledge();

    const isCreator = item.createdByMemberId === caller.member.id;
    const isDHPlus = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC");
    if (!isCreator && !isDHPlus) {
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

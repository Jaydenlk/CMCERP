// `recruitment/` 模块核心业务逻辑 — 《接口》§3.11 全部端点。
//
// 红线核对（《任务卡》T39 禁止触碰清单，逐条对应实现位置）：
// 1. 判据（《数据模型》§17.1/12.1）：`RecruitmentApplication` 为飞书→系统
//    单向同步——`syncFromFeishu()` 只 upsert 表单原始字段
//    （`name`/`phone`/`email`/`photoAttachment`/`signatureAttachment`），
//    只允许系统侧回写自身的 `status`/`mergedIntoMemberId` 派生字段；
//    `reviewApplication()`/`mergeApplication()` 只写 `status`/
//    `mergedIntoMemberId`，不触碰表单原始字段。
// 2. 并发使用同一 `single_use` 邀请码注册两次仅一个成功——本模块不重复
//    实现该并发控制，`InviteCode`/`InviteCodeUsageRecord` 实体与消费逻辑
//    直接复用 T03 `../auth/` 已落地的实体与 `auth.service.ts
//    registerWithInviteCode()` 原子 UPDATE 手法（见该文件头部"归属说明"
//    注释）。本模块新增的 `InviteCode.usedCount` 相关操作仅限"生成
//    /列表/作废"管理侧动作，不涉及消费路径，天然不与该并发控制冲突。
//
// trap-1 提示：`RecruitmentApplication.status` 是独立状态机，守卫见
// `./recruitment-application-status.state-machine.ts`，禁止写通用
// `setStatus()` 工具函数跨实体复用（同目录不导入 `InviteCode.status` 的
// 守卫，两者互相独立）。
import { Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, IsNull, Repository } from "typeorm";
import { isUUID } from "class-validator";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { InviteCode, InviteCodeType } from "../auth/entities/invite-code.entity";
import { InviteCodeUsageRecord } from "../auth/entities/invite-code-usage-record.entity";
import {
  assertInviteCodeStatusTransition,
  IllegalInviteCodeStatusTransitionError,
  resolveEffectiveInviteCodeStatus,
} from "../auth/invite-code-status.state-machine";
import {
  RecruitmentApplication,
  RecruitmentApplicationStatus,
} from "./entities/recruitment-application.entity";
import {
  assertRecruitmentApplicationStatusTransitionLegal,
  IllegalRecruitmentApplicationStatusTransitionError,
} from "./recruitment-application-status.state-machine";
import { ApprovalService } from "../approval/approval.service";
import { FEISHU_FORM_SYNC_PROVIDER } from "./sync/feishu-form-sync.provider.interface";
import type { FeishuFormSyncProvider } from "./sync/feishu-form-sync.provider.interface";
import { ListApplicationsQueryDto } from "./dto/list-applications-query.dto";
import { ReviewApplicationDto } from "./dto/review-application.dto";
import { MergeApplicationDto } from "./dto/merge-application.dto";
import { CreateInviteCodeDto } from "./dto/create-invite-code.dto";
import { ListInviteCodesQueryDto } from "./dto/list-invite-codes-query.dto";
import {
  forbiddenRole,
  notFound,
  resourceConflict,
  stateTransitionIllegal,
  validationFailed,
} from "./recruitment-http-error.util";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const DEFAULT_INVITE_CODE_EXPIRY_DAYS = 30;

/** 手机号规范化——去除空白/连字符，供 `dedupKey` 与去重合并比对使用（PRD §4.13"自动去重合并"）。 */
function normalizePhone(phone: string): string {
  return phone.replace(/[\s-]/g, "");
}

function generateInviteCodeValue(): string {
  return `INV-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

@Injectable()
export class RecruitmentService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(RecruitmentApplication)
    private readonly applicationRepo: Repository<RecruitmentApplication>,
    @InjectRepository(InviteCode)
    private readonly inviteCodeRepo: Repository<InviteCode>,
    @InjectRepository(InviteCodeUsageRecord)
    private readonly inviteCodeUsageRecordRepo: Repository<InviteCodeUsageRecord>,
    private readonly approvalService: ApprovalService,
    @Inject(FEISHU_FORM_SYNC_PROVIDER)
    private readonly feishuSyncProvider: FeishuFormSyncProvider,
  ) {}

  // ---------------------------------------------------------------------
  // 飞书表单同步（《任务卡》T39 step2，非 REST 端点，供定时任务/手工触发调用）
  // ---------------------------------------------------------------------

  /**
   * 拉取飞书表单原始记录并 upsert 落库——只写原始字段+首次插入的默认
   * `status`，已存在记录不触碰 `status`/`mergedIntoMemberId`（红线第1条）。
   * 新记录落库后所需信息已完整（邮箱/照片/签字均表单必填），故直接进入
   * `pending_review`（供管理员审批），不停留在 `submitted`
   * 中间态——执行期设计决定：《数据模型》§12.1.1 状态图保留 `submitted`
   * 作为"飞书表单同步落库"这一时刻的取值，但本系统未实现"资料不全"的
   * 校验分支（表单字段本身已是必填），故同一次同步内落库后立即完成"资料
   * 补全"迁移；不建议调用方假设两者可分离为跨请求的两个动作。
   */
  async syncFromFeishu(): Promise<{ synced: number; lastSyncedAt: Date }> {
    const rawRecords = await this.feishuSyncProvider.fetchApplications();
    const now = new Date();

    for (const raw of rawRecords) {
      const existing = await this.applicationRepo.findOne({
        where: { feishuFormRecordId: raw.feishuFormRecordId },
      });

      if (existing) {
        existing.name = raw.name;
        existing.phone = raw.phone;
        existing.email = raw.email;
        existing.photoAttachment = raw.photoAttachment;
        existing.signatureAttachment = raw.signatureAttachment;
        existing.dedupKey = normalizePhone(raw.phone);
        existing.lastSyncedAt = now;
        await this.applicationRepo.save(existing);
        continue;
      }

      const created = this.applicationRepo.create({
        feishuFormRecordId: raw.feishuFormRecordId,
        name: raw.name,
        phone: raw.phone,
        email: raw.email,
        photoAttachment: raw.photoAttachment,
        signatureAttachment: raw.signatureAttachment,
        dedupKey: normalizePhone(raw.phone),
        status: "submitted",
        mergedIntoMemberId: null,
        lastSyncedAt: now,
      });
      const saved = await this.applicationRepo.save(created);

      // 落库即完成"资料补全"迁移（本文件方法头注释已披露的设计决定）。
      assertRecruitmentApplicationStatusTransitionLegal(saved.status, "pending_review");
      saved.status = "pending_review";
      await this.applicationRepo.save(saved);
    }

    return { synced: rawRecords.length, lastSyncedAt: now };
  }

  // ---------------------------------------------------------------------
  // GET /recruitment/applications（《接口》§3.11 行1）
  // ---------------------------------------------------------------------

  async listApplications(callerId: string, query: ListApplicationsQueryDto) {
    await this.assertDHPlus(callerId);

    const all = await this.applicationRepo.find({
      where: query.status ? { status: query.status } : {},
    });
    const page = query.page ?? 1;
    const pageSize = query.pageSize ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const start = (page - 1) * pageSize;
    const pageItems = all.slice(start, start + pageSize);
    // 《接口》§3.11 行1 异常测试要点：同步延迟/失败时返回"上次成功同步的数据"
    // +`lastSyncedAt`，不报错导致页面空白——本接口本身就是纯读库（不现场
    // 触发同步），天然满足该判据：无论飞书侧同步是否正常，读到的都是上一次
    // `syncFromFeishu()` 落库的数据，`lastSyncedAt` 逐条数据自带。
    const lastSyncedAt = pageItems.reduce<Date | null>((latest, item) => {
      if (!item.lastSyncedAt) return latest;
      if (!latest || item.lastSyncedAt.getTime() > latest.getTime()) return item.lastSyncedAt;
      return latest;
    }, null);
    return {
      data: pageItems,
      meta: { page, pageSize, total: all.length, lastSyncedAt },
    };
  }

  // ---------------------------------------------------------------------
  // POST /recruitment/applications/:id/review（《接口》§3.11 行2）
  // ---------------------------------------------------------------------

  async reviewApplication(callerId: string, id: string, dto: ReviewApplicationDto) {
    await this.assertDHPlus(callerId);

    const application = await this.applicationRepo.findOneBy({ id });
    if (!application) throw notFound();

    const to: RecruitmentApplicationStatus = dto.decision;
    try {
      assertRecruitmentApplicationStatusTransitionLegal(application.status, to);
    } catch (err) {
      if (err instanceof IllegalRecruitmentApplicationStatusTransitionError) {
        throw stateTransitionIllegal(
          "这条报名现在的状态不能这样改，刷新看看最新情况再操作",
        );
      }
      throw err;
    }

    application.status = to;
    const saved = await this.applicationRepo.save(application);

    // 写 ApprovalRecord(subjectType='recruitment_onboarding')——复用 T13
    // `ApprovalService`，不自建独立审批状态机（同 `../equipment/equipment
    // .service.ts` approve/reject 复用手法）。
    await this.approvalService.create({
      subjectType: "recruitment_onboarding",
      subjectId: application.id,
      reviewRound: "sole_by_department_head_or_instructor_chair",
      approverMemberId: callerId,
      decision: dto.decision,
      comment: dto.comment ?? null,
    });

    return { application: saved };
  }

  // ---------------------------------------------------------------------
  // POST /recruitment/applications/:id/merge（《接口》§3.11 行3）
  // ---------------------------------------------------------------------

  async mergeApplication(callerId: string, id: string, dto: MergeApplicationDto) {
    await this.assertDHPlus(callerId);

    const application = await this.applicationRepo.findOneBy({ id });
    if (!application) throw notFound();

    // 已合并记录重复合并 → 409（《接口》§3.11 行3 异常测试要点）；状态机层面
    // `onboarded` 本身也无出弧，双重防线（先业务语义判断给更精确的错误码）。
    if (application.status === "onboarded") {
      throw resourceConflict("这条报名已经合并过了，不能重复合并");
    }

    const targetMember = await this.memberRepo.findOneBy({ id: dto.targetMemberId });
    if (!targetMember) {
      throw validationFailed("目标成员不存在，检查一下是不是选错了");
    }

    try {
      assertRecruitmentApplicationStatusTransitionLegal(application.status, "onboarded");
    } catch (err) {
      if (err instanceof IllegalRecruitmentApplicationStatusTransitionError) {
        throw stateTransitionIllegal(
          "这条报名现在的状态不能直接合并，需先完成审批",
        );
      }
      throw err;
    }

    application.status = "onboarded";
    application.mergedIntoMemberId = targetMember.id;
    const saved = await this.applicationRepo.save(application);
    return { application: saved };
  }

  // ---------------------------------------------------------------------
  // POST /invite-codes（《接口》§3.11 行4）
  // ---------------------------------------------------------------------

  async createInviteCode(callerId: string, dto: CreateInviteCodeDto) {
    await this.assertDHPlus(callerId);

    const isSingleUse = dto.codeType === "single_use";
    const maxUses = isSingleUse ? 1 : dto.maxUses ?? 1;
    if (!isSingleUse && maxUses < 1) {
      throw validationFailed("批量码的使用次数上限至少为 1");
    }

    const expiresAt = dto.expiresAt
      ? new Date(dto.expiresAt)
      : new Date(Date.now() + resolveDefaultExpiryDays() * 24 * 60 * 60 * 1000);

    const inviteCode = this.inviteCodeRepo.create({
      codeValue: generateInviteCodeValue(),
      codeType: dto.codeType,
      maxUses,
      usedCount: 0,
      expiresAt,
      createdByMemberId: callerId,
      status: "active",
      revokedAt: null,
    });
    const saved = await this.inviteCodeRepo.save(inviteCode);
    return { inviteCode: saved };
  }

  // ---------------------------------------------------------------------
  // GET /invite-codes（《接口》§3.11 行5）
  // ---------------------------------------------------------------------

  async listInviteCodes(callerId: string, query: ListInviteCodesQueryDto) {
    await this.assertDHPlus(callerId);

    const all = await this.inviteCodeRepo.find({
      where: query.status ? { status: query.status } : {},
    });
    const page = query.page ?? 1;
    const pageSize = query.pageSize ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const start = (page - 1) * pageSize;
    const pageItems = all.slice(start, start + pageSize);
    return { data: pageItems, meta: { page, pageSize, total: all.length } };
  }

  // ---------------------------------------------------------------------
  // PATCH /invite-codes/:id/revoke（《接口》§3.11 行6）
  // ---------------------------------------------------------------------

  async revokeInviteCode(callerId: string, id: string) {
    await this.assertDHPlus(callerId);

    const inviteCode = await this.inviteCodeRepo.findOneBy({ id });
    if (!inviteCode) throw notFound();

    // 判据（《数据模型》§12.2.1／T39 禁止触碰清单）：`exhausted`/`expired`/
    // `revoked` 三个终态无任何回到 `active` 的迁移，本处校验的是"能否作废"，
    // 即 `resolveEffectiveInviteCodeStatus() -> revoked` 这条弧是否合法；
    // 已 `exhausted`/`expired`（含到期但字段仍为 `active` 的派生态）再作废
    // 一律拒绝（《接口》§3.11 行6 错误语义原文）。
    const effectiveStatus = resolveEffectiveInviteCodeStatus(inviteCode);
    try {
      assertInviteCodeStatusTransition(effectiveStatus, "revoked");
    } catch (err) {
      if (err instanceof IllegalInviteCodeStatusTransitionError) {
        throw stateTransitionIllegal(
          "这个邀请码已经是终态了（用完/过期/已作废），不能再作废",
        );
      }
      throw err;
    }

    inviteCode.status = "revoked";
    inviteCode.revokedAt = new Date();
    const saved = await this.inviteCodeRepo.save(inviteCode);
    return { inviteCode: saved };
  }

  // ---------------------------------------------------------------------
  // GET /invite-codes/:id/usage-records（G42，docs/23 §5 后端缺口）
  //
  // 数据源核实结论（DELIVERY-G42.md 详述）：《数据模型》§12.3
  // `InviteCodeUsageRecord` 表已由 T03 落地（`../auth/entities/
  // invite-code-usage-record.entity.ts`），`auth.service.ts
  // registerWithInviteCode()` 在邀请码注册成功事务内已写入该表——本端点
  // 只是只读暴露既有数据，不需要新迁移/新表。
  // ---------------------------------------------------------------------

  async listInviteCodeUsageRecords(callerId: string, id: string) {
    await this.assertDHPlus(callerId);

    // 同 `dashboard.service.ts`（G12 判据）：非 UUID 的 `:id` 若直接进
    // `findOneBy` 会被 TypeORM 原样拼进 SQL，Postgres 对非法 UUID 字面量抛
    // `22P02`，未经本仓库任何异常过滤器转译会以 500 落地——不是"记录不存在"
    // （404 语义），是"请求格式本身不对"，故查库前提前拦截返回 400。
    if (!isUUID(id)) {
      throw validationFailed("邀请码 id 格式不对，检查一下再试");
    }

    const inviteCode = await this.inviteCodeRepo.findOneBy({ id });
    if (!inviteCode) throw notFound();

    const records = await this.inviteCodeUsageRecordRepo.find({
      where: { inviteCodeId: id },
    });
    // fake repo（测试替身）与 TypeORM 真实 Repository 均不保证 `find()` 顺序，
    // 应用层显式按 `usedAt` 降序排序（最近使用在前，同 `listApplications`/
    // `listInviteCodes` 既有"应用层处理列表"手法，不依赖数据库隐式顺序）。
    records.sort((a, b) => b.usedAt.getTime() - a.usedAt.getTime());

    const memberIds = [...new Set(records.map((r) => r.usedByMemberId))];
    const members = memberIds.length
      ? await this.memberRepo.find({ where: { id: In(memberIds) } })
      : [];
    const memberNameById = new Map(members.map((m) => [m.id, m.name]));

    const data = records.map((record) => ({
      id: record.id,
      inviteCodeId: record.inviteCodeId,
      usedByMemberId: record.usedByMemberId,
      usedByMemberName: memberNameById.get(record.usedByMemberId) ?? "未知成员",
      usedAt: record.usedAt,
    }));

    return { data };
  }

  // ---------------------------------------------------------------------
  // 私有辅助方法
  // ---------------------------------------------------------------------

  private async assertDHPlus(callerId: string): Promise<void> {
    const caller = await this.memberRepo.findOneBy({ id: callerId });
    if (!caller) throw unauthenticated();
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId: callerId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(caller, activeRoleAssignments);
    if (!this.isDHPlus(roleCodes)) {
      throw forbiddenRole();
    }
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }
}

function resolveDefaultExpiryDays(): number {
  const raw = process.env.INVITE_CODE_DEFAULT_EXPIRY_DAYS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_INVITE_CODE_EXPIRY_DAYS;
}

export type { InviteCodeType };

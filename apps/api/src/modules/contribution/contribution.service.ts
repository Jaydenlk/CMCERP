// `contribution/` 模块核心业务逻辑 — 《接口》§3.6 全部 7 个端点。
//
// 危险区依赖（《任务卡》T20"禁止触碰清单"逐条对应实现位置）：本服务只负责
// 仓储读写与请求编排，全部计分算法委托 `./scoring.ts`（纯函数，不重复实现
// 权重连乘/合理拒绝判据/按段计入逻辑，避免同一红线判据出现两处不一致实现）。
//
// 依赖方向（同 `../handoff/handoff.service.ts` 头部注释"依赖方向"一节的既有
// 设计思路）：本模块直接注入 `Member`/`RoleAssignment`/`Task`/`TaskAssignment`/
// `HoldingTraceRecord` 仓储读取，不导入/调用其余模块的 service，避免跨模块
// 反向耦合。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { isUUID } from "class-validator";
import { And, IsNull, LessThanOrEqual, MoreThanOrEqual, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { HoldingTraceRecord } from "../handoff/entities/holding-trace-record.entity";
import { ContributionLedgerEntry } from "./entities/contribution-ledger-entry.entity";
import {
  ContributionWeightConfig,
  ContributionWeightDimension,
} from "./entities/contribution-weight-config.entity";
import { Badge } from "./entities/badge.entity";
import { MemberBadge } from "./entities/member-badge.entity";
// C-4（docs/17 §2 波C）"四附件接线"：`iconAttachment` 引用的 fileId 存在性
// 校验。本模块既有约定"直接注入仓储读取，不导入/调用其余模块的 service"
// （见文件头注释"依赖方向"一节），故这里注入 `UploadedFile` 仓储本身
// （只读存在性查询），不注入 `../files/files.service.ts` 的 `FilesService`
// （保持既有架构边界，不引入新的跨模块 service 依赖）。
import { UploadedFile } from "../files/entities/uploaded-file.entity";
import { LedgerQueryDto } from "./dto/ledger-query.dto";
import { LeaderboardQueryDto } from "./dto/leaderboard-query.dto";
import { UpdateWeightConfigDto } from "./dto/update-weight-config.dto";
import { CreateBadgeDto } from "./dto/create-badge.dto";
import { AwardBadgeDto } from "./dto/award-badge.dto";
import { forbiddenVisibility, notFound, resourceConflict, validationFailed } from "./contribution-http-error.util";
import {
  toBadgeView,
  toLedgerEntryView,
  toMemberBadgeView,
  toWeightConfigView,
} from "./contribution-view.util";
import { pickEffectiveWeightSnapshot } from "./scoring";

const WEIGHT_DIMENSIONS: ContributionWeightDimension[] = [
  "difficulty",
  "quality",
  "timeliness",
  "role",
];

@Injectable()
export class ContributionService {
  constructor(
    @InjectRepository(Member) private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(HoldingTraceRecord)
    private readonly holdingTraceRepo: Repository<HoldingTraceRecord>,
    @InjectRepository(ContributionLedgerEntry)
    private readonly ledgerRepo: Repository<ContributionLedgerEntry>,
    @InjectRepository(ContributionWeightConfig)
    private readonly weightConfigRepo: Repository<ContributionWeightConfig>,
    @InjectRepository(Badge) private readonly badgeRepo: Repository<Badge>,
    @InjectRepository(MemberBadge)
    private readonly memberBadgeRepo: Repository<MemberBadge>,
    @InjectRepository(UploadedFile)
    private readonly uploadedFileRepo: Repository<UploadedFile>,
  ) {}

  // ---------------------------------------------------------------------
  // GET /contribution/ledger（《接口》§3.6 行1）
  // ---------------------------------------------------------------------

  async getLedger(callerId: string, query: LedgerQueryDto) {
    const caller = await this.getCallerContext(callerId);
    const targetMemberId = query.memberId ?? callerId;

    if (targetMemberId !== callerId && !this.isDHPlus(caller.roleCodes)) {
      throw forbiddenVisibility("干事只能查自己的贡献度，查不了别人的");
    }

    const where: Record<string, unknown> = { memberId: targetMemberId };
    const fromCondition = query.fromDate ? MoreThanOrEqual(new Date(query.fromDate)) : null;
    const toCondition = query.toDate ? LessThanOrEqual(new Date(query.toDate)) : null;
    if (fromCondition && toCondition) {
      where.createdAt = And(fromCondition, toCondition);
    } else if (fromCondition) {
      where.createdAt = fromCondition;
    } else if (toCondition) {
      where.createdAt = toCondition;
    }

    const entries = await this.ledgerRepo.find({ where });
    const sorted = entries.slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { data: sorted.map(toLedgerEntryView) };
  }

  // ---------------------------------------------------------------------
  // GET /contribution/leaderboard（《接口》§3.6 行2）
  // ---------------------------------------------------------------------

  async getLeaderboard(callerId: string, query: LeaderboardQueryDto) {
    const caller = await this.getCallerContext(callerId);

    const memberWhere: Record<string, unknown> = {};
    if (query.department) memberWhere.department = query.department;
    const members = await this.memberRepo.find({ where: memberWhere });
    const memberIds = new Set(members.map((m) => m.id));

    const allEntries = await this.ledgerRepo.find();
    const totals = new Map<string, number>();
    for (const entry of allEntries) {
      if (!memberIds.has(entry.memberId)) continue;
      if (query.fromDate && entry.createdAt.getTime() < new Date(query.fromDate).getTime()) continue;
      if (query.toDate && entry.createdAt.getTime() > new Date(query.toDate).getTime()) continue;
      const delta = entry.isNegative ? -Number(entry.weightedScore) : Number(entry.weightedScore);
      totals.set(entry.memberId, (totals.get(entry.memberId) ?? 0) + delta);
    }

    const ranked = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([memberId, totalScore], index) => ({ rank: index + 1, memberId, totalScore }));

    // 干事（`ST`）只看脱敏排行——仅排名不显示他人具体分值（《接口》§3.6
    // open_questions"暂定仅排名脱敏"，本任务按此口径落地，待用户最终确认
    // 更细粒度口径前不展示具体分值给非 DH+ 角色）。
    if (this.isDHPlus(caller.roleCodes)) {
      return { data: ranked };
    }
    return { data: ranked.map(({ rank, memberId }) => ({ rank, memberId })) };
  }

  // ---------------------------------------------------------------------
  // GET /contribution/weight-config（《接口》§3.6 行3）
  // ---------------------------------------------------------------------

  async getWeightConfig() {
    const rows = await this.weightConfigRepo.find();
    const sorted = rows
      .slice()
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime());
    return { data: sorted.map(toWeightConfigView) };
  }

  // ---------------------------------------------------------------------
  // PATCH /contribution/weight-config/:dimension（《接口》§3.6 行4）
  // ---------------------------------------------------------------------

  async updateWeightConfig(dimension: ContributionWeightDimension, dto: UpdateWeightConfigDto) {
    if (!WEIGHT_DIMENSIONS.includes(dimension)) {
      throw validationFailed("这个权重维度不存在，检查一下拼写");
    }
    // 写入新记录而非覆盖历史（《数据模型》§8.2 字面：权重变更留痕，配合回归
    // 测试快照），历史行永久保留供 `pickEffectiveWeightSnapshot()` 回溯查询。
    const saved = await this.weightConfigRepo.save(
      this.weightConfigRepo.create({
        dimension,
        weightValue: dto.weightValue,
        effectiveFrom: new Date(dto.effectiveFrom),
      }),
    );
    return { weightConfig: toWeightConfigView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /badges（《接口》§3.6 行5）
  // ---------------------------------------------------------------------

  async listBadges() {
    const badges = await this.badgeRepo.find();
    return { data: badges.map(toBadgeView) };
  }

  // ---------------------------------------------------------------------
  // POST /badges（《接口》§3.6 行6）
  // ---------------------------------------------------------------------

  async createBadge(dto: CreateBadgeDto) {
    const existing = await this.badgeRepo.findOneBy({ name: dto.name });
    if (existing) {
      throw resourceConflict("这个徽章名字已经存在了，换一个");
    }
    // C-4（docs/17 §2 波C）"四附件接线"：`iconAttachment` 数组元素如今是
    // `POST /files` 返回的 fileId（本地上传引用），逐个校验存在性。
    for (const fileId of dto.iconAttachment ?? []) {
      const fileExists = await this.uploadedFileRepo.findOneBy({ id: fileId });
      if (!fileExists) {
        throw notFound("引用的文件不存在，检查一下上传是否成功");
      }
    }
    const saved = await this.badgeRepo.save(
      this.badgeRepo.create({
        name: dto.name,
        iconAttachment: dto.iconAttachment ?? null,
        criteria: dto.criteria ?? null,
      }),
    );

    // C-4 返修（AUDIT-C4 FAIL 根因）：存在性校验从不写
    // `uploaded_files.entityType`/`entityId`——导致 R9 "徽章图标任意已登录
    // 成员可见" 这条授权分支在生产环境永远拿不到匹配行、恒 403。这里在拿
    // 到 `saved.id` 后紧邻绑定。本模块既有架构边界是"直接注入仓储读取，
    // 不导入/调用其余模块的 service"（见文件头 import 处注释），故不注入
    // `FilesService` 只为调用 `bindToEntity()`，改为对已注入的
    // `uploadedFileRepo` 直接做等价的字段回填——只对 UUID 形态的值绑（同
    // `equipment.service.ts`/`timetable.service.ts` 既有写法，DTO 层
    // `iconAttachment` 只声明 `@IsString()`，非本地上传引用的值不绑）。
    for (const fileId of dto.iconAttachment ?? []) {
      if (isUUID(fileId)) {
        const fileRow = await this.uploadedFileRepo.findOneBy({ id: fileId });
        if (fileRow) {
          fileRow.entityType = "badge";
          fileRow.entityId = saved.id;
          await this.uploadedFileRepo.save(fileRow);
        }
      }
    }

    return { badge: toBadgeView(saved) };
  }

  // ---------------------------------------------------------------------
  // POST /members/:id/badges（《接口》§3.6 行7）
  // ---------------------------------------------------------------------

  async awardBadge(memberId: string, dto: AwardBadgeDto) {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) throw notFound("没找到这个成员");

    const badge = await this.badgeRepo.findOneBy({ id: dto.badgeId });
    if (!badge) throw notFound("没找到这个徽章");

    const existing = await this.memberBadgeRepo.findOneBy({ memberId, badgeId: dto.badgeId });
    if (existing) {
      throw resourceConflict("这个成员已经有这枚徽章了，不能重复授予");
    }

    const saved = await this.memberBadgeRepo.save(
      this.memberBadgeRepo.create({ memberId, badgeId: dto.badgeId, awardedAt: new Date() }),
    );
    return { memberBadge: toMemberBadgeView(saved) };
  }

  // ---------------------------------------------------------------------
  // 供其余任务（如任务完成计分/接力段落计分的写入触发点）复用的内部工具，
  // 本任务范围内暂无调用方触发这些写入路径的上游事件（任务完成审核通过、
  // 交接确认等属 T12/T13/T16 已合并范围，本任务不反向修改其代码），故以下
  // 方法仅供 `contribution-scoring.spec.ts`/未来任务集成时复用，当前不在
  // REST 层直接暴露写入端点（《接口》§3.6 表格 7 行均未登记"记一笔贡献"类
  // 端点，写入职责留给触发事件方——同 `HandoffPacket` 创建时机决定由
  // `handoff.service.ts` 触发交接，而非本模块反向轮询）。
  // ---------------------------------------------------------------------

  /** 组装当前生效的四维权重快照，供计分引擎调用（`asOf` 默认当前时刻，测试可显式传入避免依赖真实墙钟）。 */
  async getEffectiveWeightSnapshot(asOf: Date) {
    const rows = await this.weightConfigRepo.find();
    return pickEffectiveWeightSnapshot(rows, asOf);
  }

  private async getCallerContext(
    memberId: string,
  ): Promise<{ member: Member; roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) throw notFound("没找到你的成员信息，重新登录看看");
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);
    return { member, roleCodes };
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }
}

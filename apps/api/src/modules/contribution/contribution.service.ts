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
import { isScoringEligible, pickEffectiveWeightSnapshot } from "./scoring";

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

  // G3/G6（用户拍板，逐字执行）：三档可见性 + 行内 memberName，查询层强制
  // 实现（R9），不在 controller/前端裁剪：
  //   ①干事无 KPI 的部长/指导老师/主席（DH+ 及以上）不计分、不上榜、不参与
  //     排名——`isScoringEligible()`（唯一判据入口，同 `scoring.ts` 头部
  //     "跳过 DH+"一节）把行集合过滤到仅 `staff`（ST）成员，此为查询层强制
  //     过滤，DH+ 及以上成员即使有历史流水也绝不出现在行集合里。系统管理员
  //     （`+SA` 叠加角色，见《总纲》断点区 2026-07-12 拍板"SA 按部长+同等或
  //     全见处理"）与部长同档处理——同样不计分/不上榜/不参与排名，即使其
  //     `baseRole='staff'`：`eligibleMembers` 额外排除当前持有生效
  //     `system_admin` 角色任命的成员（`isScoringEligible(m.baseRole)` 本身
  //     不变，纯函数仍只按 `baseRole` 判断，SA 排除是本方法这一层叠加的
  //     独立过滤，不污染 `scoring.ts` 的判据签名）。
  //   ②干事（ST）只返回自己一行——在全体 ST 排行中的真实名次 + 自己的真实
  //     分数（不脱敏；旧实现"仅排名不含分值"的脱敏口径已被本次用户拍板取代，
  //     REST 层 `contribution.spec.ts` 对应旧断言需同步更新，见交付报告）。
  //   ③部长（DH）及以上/`+SA` 返回全部干事行 + 真实分数——`isDHPlus()` 同时
  //     检查 `roleCodes` 内的 `"+SA"`（见该方法定义处说明）。
  async getLeaderboard(callerId: string, query: LeaderboardQueryDto) {
    const caller = await this.getCallerContext(callerId);

    const memberWhere: Record<string, unknown> = {};
    if (query.department) memberWhere.department = query.department;
    const members = await this.memberRepo.find({ where: memberWhere });
    // 唯一判据入口：`isScoringEligible()` 是行集合是否含某成员的**唯一**
    // baseRole 侧过滤点（不额外叠加 DB 层 `baseRole` 查询条件），确保"部长
    // 无 KPI 不上榜"这条业务判据只有一处实现，不会出现查询条件和判据函数
    // 各说各话、未来改一处忘改另一处的分裂风险（同 `isDeclineEventNegative()`
    // 设计原则）。SA 排除是叠加角色侧的独立判据（见上方注释），与
    // `isScoringEligible()` 各自负责一个维度，用 `&&` 合并。
    const activeSystemAdminAssignments = await this.roleAssignmentRepo.find({
      where: { roleType: "system_admin", endedAt: IsNull() },
    });
    const systemAdminMemberIds = new Set(
      activeSystemAdminAssignments.map((a) => a.memberId),
    );
    const eligibleMembers = members.filter(
      (m) => isScoringEligible(m.baseRole) && !systemAdminMemberIds.has(m.id),
    );
    const memberById = new Map(eligibleMembers.map((m) => [m.id, m]));

    const allEntries = await this.ledgerRepo.find();
    const totals = new Map<string, number>();
    for (const entry of allEntries) {
      if (!memberById.has(entry.memberId)) continue;
      if (query.fromDate && entry.createdAt.getTime() < new Date(query.fromDate).getTime()) continue;
      if (query.toDate && entry.createdAt.getTime() > new Date(query.toDate).getTime()) continue;
      const delta = entry.isNegative ? -Number(entry.weightedScore) : Number(entry.weightedScore);
      totals.set(entry.memberId, (totals.get(entry.memberId) ?? 0) + delta);
    }
    // 分值为 0（无流水）的 ST 成员仍需出现在行集合里（"干事只见自己一行"须
    // 对零分新人也成立），故以 `eligibleMembers` 而非 `totals` 的 key 集合
    // 为行集合基准。
    for (const member of eligibleMembers) {
      if (!totals.has(member.id)) totals.set(member.id, 0);
    }

    const ranked = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([memberId, totalScore], index) => ({
        rank: index + 1,
        memberId,
        memberName: memberById.get(memberId)?.name ?? null,
        totalScore,
      }));

    if (this.isDHPlus(caller.roleCodes)) {
      return { data: ranked };
    }
    // 干事：只返回自己一行（在全 ST 排行中的名次 + 自己的真实分数）。行集合
    // 本就已限定仅 ST 成员，调用者若不在 `ranked` 里（如调用者本身是 DH+ 却
    // 因数据异常落到这个分支，或调用者是 ST 但恰好不在本次 `department`
    // 过滤范围内）返回空数组，不得回退成展示他人数据。
    return { data: ranked.filter((row) => row.memberId === callerId) };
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
  // GET /contribution/badges/members（G7，新增聚合端点）
  // ---------------------------------------------------------------------
  // 徽章获得者聚合：badge → 获得成员列表（含 memberName + awardedAt）。
  // 《接口设计》§3.6 原表未登记本端点（本任务范围内最小设计，见交付报告
  // 披露）；可见性口径 P-6 未拍板，按 R3/R9 保守默认：ST 只见自己获得的
  // 徽章，DH+ 见全部成员的获得记录——查询层过滤，不在 controller 裁剪。
  async getMemberBadges(callerId: string) {
    const caller = await this.getCallerContext(callerId);
    const isDHPlus = this.isDHPlus(caller.roleCodes);

    const memberBadges = await this.memberBadgeRepo.find();
    const scoped = isDHPlus
      ? memberBadges
      : memberBadges.filter((mb) => mb.memberId === callerId);

    // 用 in-memory 过滤而非 TypeORM 数组 where（OR 语义）——与
    // `getLeaderboard()` 同一取舍：本模块测试替身 `FakeContributionDb` 只
    // 支持单一 `where` 对象（见 `test-support/fake-contribution-db.ts`
    // `matchesPartial`），保持全模块查询模式一致，避免真库/替身行为分裂。
    const memberIdSet = new Set(scoped.map((mb) => mb.memberId));
    const allMembers = await this.memberRepo.find();
    const memberNameById = new Map(
      allMembers.filter((m) => memberIdSet.has(m.id)).map((m) => [m.id, m.name]),
    );

    const badges = await this.badgeRepo.find();
    const badgeById = new Map(badges.map((b) => [b.id, b]));

    const grouped = new Map<
      string,
      { badgeId: string; badgeName: string; members: { memberId: string; memberName: string | null; awardedAt: Date }[] }
    >();
    for (const mb of scoped) {
      const badge = badgeById.get(mb.badgeId);
      if (!badge) continue; // FK 保证不应发生，防御性跳过而非崩溃
      if (!grouped.has(mb.badgeId)) {
        grouped.set(mb.badgeId, { badgeId: badge.id, badgeName: badge.name, members: [] });
      }
      grouped.get(mb.badgeId)!.members.push({
        memberId: mb.memberId,
        memberName: memberNameById.get(mb.memberId) ?? null,
        awardedAt: mb.awardedAt,
      });
    }

    return { data: [...grouped.values()] };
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

  // 《总纲》断点区 2026-07-12 拍板原文："SA 按部长+同等或全见处理"——`+SA`
  // 是叠加角色码（源于 `RoleAssignment.roleType='system_admin'`，与
  // `baseRole` 无关，见 `role-code.util.ts` `computeRoleCodes()`），系统
  // 管理员即使 `baseRole='staff'`（如 `roleCodes=["ST","+SA"]`）也必须与
  // DH+ 同档：可见全部干事真实分数，而非落入 ST-only-self 档。本判据是
  // `getLeaderboard()`/`getMemberBadges()` 两处调用的唯一可见性分流入口。
  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC") || roleCodes.includes("+SA");
  }
}

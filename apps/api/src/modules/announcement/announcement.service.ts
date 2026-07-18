// `announcement/` 模块核心业务逻辑 — docs/17 §4 ANN-1 全部 6 个端点。
//
// 红线核对（卡文"明确禁止"逐条对应实现位置）：
// 1. 不发通知——本文件任何方法都不导入 `../notification/*`，`publish()`
//    只在事务内写 `AnnouncementRecipient(status='PENDING')`，enqueue 留给
//    未派发的 ANN-2。
// 2. 不建公开端点——本 Controller 全部方法 `@VisibilityScope("IC")`，无
//    `PUBLIC` scope。
// 3. 编辑不得直改 published revision——`updateAnnouncement()` 永远
//    `revisionRepo.create()` + `save()` 新行，从不对旧 `AnnouncementRevision`
//    行调用 `save()`。
// 4. 不在 controller 裁受众——受众解析（`resolveAudienceMemberIds()`）与
//    ACTIVE 过滤全在本 service 查询层完成。
// 5. 不内存 outbox——`AnnouncementRecipient` 直接持久化到表，不用进程内
//    Map/Array 模拟。
// 6. 发布事务原子——`publish()` 用 `announcementRepo.manager.transaction()`
//    包裹"建 Publication→冻结 ACTIVE 受众→更新 publishedRevisionNumber"，
//    enqueue（本卡无）会在事务外，不属本卡范围。
import { Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { isUUID } from "class-validator";
import { In, IsNull, Repository } from "typeorm";
import { Member, MemberBaseRole, MemberDepartment } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { Announcement } from "./entities/announcement.entity";
import {
  AnnouncementRevision,
  AnnouncementAudienceKind,
} from "./entities/announcement-revision.entity";
import { AnnouncementPublication } from "./entities/announcement-publication.entity";
import { AnnouncementRecipient } from "./entities/announcement-recipient.entity";
import { CreateAnnouncementDto } from "./dto/create-announcement.dto";
import { UpdateAnnouncementDto } from "./dto/update-announcement.dto";
import { CreatePublicationDto } from "./dto/create-publication.dto";
import { ListAnnouncementsQueryDto } from "./dto/list-announcements-query.dto";
import { ListPublicationsQueryDto } from "./dto/list-publications-query.dto";
import {
  assertAnnouncementStatusTransitionLegal,
  IllegalAnnouncementStatusTransitionError,
} from "./announcement-status.util";
import {
  assertTitleValid,
  assertBodyMarkdownValid,
  assertAudienceValid,
  assertEventTimeValid,
  AnnouncementContentValidationError,
} from "./announcement-content.util";
import {
  notFound,
  forbiddenRole,
  validationFailed,
  announcementVersionConflict,
  announcementArchived,
  initialPublicationMustBroadcast,
  noUnpublishedChanges,
  publicationNotFound,
} from "./announcement-http-error.util";
import {
  ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
  type AnnouncementDeliveryStats,
  type AnnouncementDeliveryStatsService,
} from "./announcement-delivery-stats.contract";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

@Injectable()
export class AnnouncementService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(Announcement)
    private readonly announcementRepo: Repository<Announcement>,
    @InjectRepository(AnnouncementRevision)
    private readonly revisionRepo: Repository<AnnouncementRevision>,
    @InjectRepository(AnnouncementPublication)
    private readonly publicationRepo: Repository<AnnouncementPublication>,
    @InjectRepository(AnnouncementRecipient)
    private readonly recipientRepo: Repository<AnnouncementRecipient>,
    // D16：锁定接口注入（任务卡"依赖的锁定接口"），只认接口不认实现——本模块
    // 不 import `notification/` 任何具体类（R10/契约文件头注释详述）。真实
    // 绑定由 leader 在集成阶段于 `notification.module.ts`/
    // `announcement.module.ts` 补齐；`@Inject` 字符串 token 在提供方缺席时
    // DI 容器会报 `UnknownDependenciesException`（非 `@Optional`，故意——统计
    // 端点若被调用但服务未接线，应该在启动期就暴露而非静默返回假数据）。
    @Inject(ANNOUNCEMENT_DELIVERY_STATS_SERVICE)
    private readonly deliveryStatsService: AnnouncementDeliveryStatsService,
  ) {}

  // ---------------------------------------------------------------------
  // POST /announcements（卡文《接口契约》行1：201 DRAFT rev1）
  // ---------------------------------------------------------------------

  async createAnnouncement(callerId: string, dto: CreateAnnouncementDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    this.validateContent(dto);

    const announcement = await this.announcementRepo.save(
      this.announcementRepo.create({
        status: "DRAFT",
        currentRevisionNumber: 1,
        publishedRevisionNumber: null,
        publicVisible: dto.publicVisible ?? false,
        createdByMemberId: callerId,
        version: 1,
      }),
    );

    const revision = await this.revisionRepo.save(
      this.revisionRepo.create({
        announcementId: announcement.id,
        revisionNumber: 1,
        title: dto.title,
        bodyMarkdown: dto.bodyMarkdown,
        audienceKind: dto.audienceKind,
        audienceValues: dto.audienceValues ?? [],
        eventStartAt: dto.eventStartAt ? new Date(dto.eventStartAt) : null,
        eventEndAt: dto.eventEndAt ? new Date(dto.eventEndAt) : null,
        createdByMemberId: callerId,
      }),
    );

    return { announcement, revision };
  }

  // ---------------------------------------------------------------------
  // GET /announcements（卡文《接口契约》行2：分页 1..100）
  // ---------------------------------------------------------------------

  async listAnnouncements(callerId: string, query: ListAnnouncementsQueryDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const page = query.page ?? 1;
    const pageSize = query.pageSize ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;

    const where = query.status ? { status: query.status } : {};
    const [rows, total] = await this.announcementRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    // CONTENT-FE-1 遗留缺口①补：列表 DTO 此前不含 title——title 活在独立的
    // `AnnouncementRevision` 表上（`(announcementId, revisionNumber)` 唯一），
    // 前端此前得对本页每一行并行发起 `GET /:id` 详情请求才能补上标题（见
    // admin-console `announcements/page.tsx` 头注释"已知契约取舍①"）。这里
    // 用一次批量查询取回本页全部 announcement 的全部 revision 行
    // （`announcementId In(ids)`），再在内存里按 `(announcementId,
    // currentRevisionNumber)` 精确匹配出"当前版本"的 title——只加 1 次查询
    // （不是 N+1），不引入 QueryBuilder join，不动实体/迁移（纯查询层）。
    const ids = rows.map((a) => a.id);
    const currentRevisions = ids.length
      ? await this.revisionRepo.find({ where: { announcementId: In(ids) } })
      : [];
    const titleByKey = new Map<string, string>();
    for (const rev of currentRevisions) {
      titleByKey.set(`${rev.announcementId}:${rev.revisionNumber}`, rev.title);
    }
    const data = rows.map((a) => ({
      ...a,
      title: titleByKey.get(`${a.id}:${a.currentRevisionNumber}`),
    }));

    return { data, meta: { page, pageSize, total } };
  }

  // ---------------------------------------------------------------------
  // GET /announcements/:id（卡文《接口契约》行3：404）
  // ---------------------------------------------------------------------

  async getAnnouncement(callerId: string, id: string) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const announcement = await this.announcementRepo.findOneBy({ id });
    if (!announcement) throw notFound();

    const currentRevision = await this.revisionRepo.findOneBy({
      announcementId: id,
      revisionNumber: announcement.currentRevisionNumber,
    });

    return { announcement, currentRevision };
  }

  // ---------------------------------------------------------------------
  // PATCH /announcements/:id（卡文《接口契约》行4：expectedVersion 必带→
  // 新 revision，409 ANNOUNCEMENT_VERSION_CONFLICT/ANNOUNCEMENT_ARCHIVED）
  // ---------------------------------------------------------------------

  async updateAnnouncement(callerId: string, id: string, dto: UpdateAnnouncementDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const announcement = await this.announcementRepo.findOneBy({ id });
    if (!announcement) throw notFound();

    if (announcement.status === "ARCHIVED") {
      throw announcementArchived();
    }

    if (announcement.version !== dto.expectedVersion) {
      throw announcementVersionConflict();
    }

    if (dto.publicVisible !== undefined) {
      announcement.publicVisible = dto.publicVisible;
    }

    this.validateContent(dto);

    const nextRevisionNumber = announcement.currentRevisionNumber + 1;
    const revision = await this.revisionRepo.save(
      this.revisionRepo.create({
        announcementId: announcement.id,
        revisionNumber: nextRevisionNumber,
        title: dto.title,
        bodyMarkdown: dto.bodyMarkdown,
        audienceKind: dto.audienceKind,
        audienceValues: dto.audienceValues ?? [],
        eventStartAt: dto.eventStartAt ? new Date(dto.eventStartAt) : null,
        eventEndAt: dto.eventEndAt ? new Date(dto.eventEndAt) : null,
        createdByMemberId: callerId,
      }),
    );

    announcement.currentRevisionNumber = nextRevisionNumber;
    announcement.version += 1;
    const saved = await this.announcementRepo.save(announcement);

    return { announcement: saved, revision };
  }

  // ---------------------------------------------------------------------
  // POST /announcements/:id/publications（卡文《接口契约》行5）
  // ---------------------------------------------------------------------

  async createPublication(callerId: string, id: string, dto: CreatePublicationDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const announcement = await this.announcementRepo.findOneBy({ id });
    if (!announcement) throw notFound();

    if (announcement.status === "ARCHIVED") {
      throw announcementArchived();
    }

    const isFirstPublication = announcement.publishedRevisionNumber === null;
    if (isFirstPublication && dto.deliveryMode !== "BROADCAST") {
      throw initialPublicationMustBroadcast();
    }

    if (
      !isFirstPublication &&
      announcement.publishedRevisionNumber === announcement.currentRevisionNumber
    ) {
      throw noUnpublishedChanges();
    }

    const revision = await this.revisionRepo.findOneBy({
      announcementId: id,
      revisionNumber: announcement.currentRevisionNumber,
    });
    if (!revision) throw notFound();

    const lastPublication = await this.publicationRepo.findOne({
      where: { announcementId: id },
      order: { sequence: "DESC" },
    });
    const nextSequence = (lastPublication?.sequence ?? 0) + 1;

    // 发布事务原子：建 Publication → 冻结 ACTIVE 受众 → 更新
    // publishedRevisionNumber → 提交（卡文逐字）。enqueue 不在事务内——本卡
    // 不做 enqueue（不发通知），交由未派发的 ANN-2 worker 扫描本表。
    return this.announcementRepo.manager.transaction(async (manager) => {
      const publicationRepo = manager.getRepository(AnnouncementPublication);
      const recipientRepo = manager.getRepository(AnnouncementRecipient);
      const announcementRepoTx = manager.getRepository(Announcement);

      let recipientMemberIds: string[] = [];
      if (dto.deliveryMode === "BROADCAST") {
        recipientMemberIds = await this.resolveAudienceMemberIds(
          revision.audienceKind,
          revision.audienceValues,
          manager.getRepository(Member),
        );
      }

      const publication = await publicationRepo.save(
        publicationRepo.create({
          announcementId: id,
          revisionId: revision.id,
          sequence: nextSequence,
          deliveryMode: dto.deliveryMode,
          recipientCount: recipientMemberIds.length,
          publishedByMemberId: callerId,
        }),
      );

      for (const memberId of recipientMemberIds) {
        await recipientRepo.save(
          recipientRepo.create({
            publicationId: publication.id,
            memberId,
            status: "PENDING",
          }),
        );
      }

      announcement.status = "PUBLISHED";
      announcement.publishedRevisionNumber = announcement.currentRevisionNumber;
      const savedAnnouncement = await announcementRepoTx.save(announcement);

      return { announcement: savedAnnouncement, publication };
    });
  }

  // ---------------------------------------------------------------------
  // GET /announcements/:id/publications
  // （CONTENT-FE-1 遗留缺口②补：发布历史分页列表——此前 `publicationId` 只在
  // `createPublication()` 响应体里产生，刷新页面后无法再查，前端"查看投递
  // 统计"入口只在本次会话内刚发布的那次之后可用，见 admin-console
  // `announcements/page.tsx` 头注释"已知契约取舍②"）。
  // ---------------------------------------------------------------------

  async listPublications(callerId: string, id: string, query: ListPublicationsQueryDto) {
    // 权限判据照抄既有端点（`assertChairOrInstructor`）：指导老师/主席允许，
    // 部长/干事/纯 isSystemAdmin 403 FORBIDDEN_ROLE。
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    // 归属校验：先确认 :id 指向的 announcement 真实存在（不存在→404
    // NOT_FOUND，与 `getAnnouncement()`/`archiveAnnouncement()` 同一模式），
    // 再用 `where: { announcementId: id }` 严格限定只返回本 announcement 下
    // 的发布记录——绝不允许省略这层过滤只按分页参数查全表，否则会把别的
    // announcement 的发布历史一并泄露出去（IDOR）。
    const announcement = await this.announcementRepo.findOneBy({ id });
    if (!announcement) throw notFound();

    const page = query.page ?? 1;
    const pageSize = query.pageSize ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;

    const [data, total] = await this.publicationRepo.findAndCount({
      where: { announcementId: id },
      order: { sequence: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return { data, meta: { page, pageSize, total } };
  }

  // ---------------------------------------------------------------------
  // GET /announcements/:id/publications/:publicationId/delivery-stats
  // （D16，docs/17d §7/§8：管理端投递统计端点）
  // ---------------------------------------------------------------------

  async getPublicationDeliveryStats(
    callerId: string,
    id: string,
    publicationId: string,
  ): Promise<AnnouncementDeliveryStats> {
    // ①两路径参数均须 UUID，否则 400 VALIDATION_FAILED（任务卡"你的
    // controller 职责"第①条；两个 `@Param()` 都是裸字符串，不经过
    // body 用的 `ValidationPipe`，须服务层显式校验——同
    // `equipment.service.ts` 对 `isUUID()` 的既有用法）。
    if (!isUUID(id) || !isUUID(publicationId)) {
      throw validationFailed("公告或发布记录的 ID 格式不对");
    }

    // ②权限守卫：指导老师/主席允许，部长/干事/纯 isSystemAdmin 403
    // FORBIDDEN_ROLE（对齐 ANN-1 既有守卫模式，未登录 401 由
    // `getCallerContext()` 内 `unauthenticated()` 处理，不到这里）。
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    // ③IDOR 铁律（docs/17d §8.2）：必须显式校验
    // `publication.announcementId === :id`，不得只按 publicationId 查询而
    // 忽略路径参数 `:id` 是否匹配；不存在或不匹配统一 404
    // PUBLICATION_NOT_FOUND（不区分两种情况，防止探测别的 announcement 下
    // 是否存在某个 publicationId）。
    const publication = await this.publicationRepo.findOneBy({ id: publicationId });
    if (!publication || publication.announcementId !== id) {
      throw publicationNotFound();
    }

    // ④调用锁定服务聚合查询（本模块不实现聚合 SQL，见契约文件头注释）。
    // ⑤响应包装（`{data: stats}`）在 controller 层完成，本方法只返回裸
    // `AnnouncementDeliveryStats`，不额外暴露任何 memberId 列表/姓名
    // （docs/17d §8.5——聚合服务本身按锁定接口签名也只返回计数，不含名单）。
    return this.deliveryStatsService.getPublicationDeliveryStats(publicationId);
  }

  // ---------------------------------------------------------------------
  // POST /announcements/:id/archive（卡文《接口契约》行6：幂等）
  // ---------------------------------------------------------------------

  async archiveAnnouncement(callerId: string, id: string) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const announcement = await this.announcementRepo.findOneBy({ id });
    if (!announcement) throw notFound();

    if (announcement.status === "ARCHIVED") {
      return { announcement };
    }

    try {
      assertAnnouncementStatusTransitionLegal(announcement.status, "ARCHIVED");
    } catch (err) {
      if (err instanceof IllegalAnnouncementStatusTransitionError) {
        throw validationFailed(err.message);
      }
      throw err;
    }

    announcement.status = "ARCHIVED";
    const saved = await this.announcementRepo.save(announcement);
    return { announcement: saved };
  }

  // ---------------------------------------------------------------------
  // 内部帮助方法
  // ---------------------------------------------------------------------

  private validateContent(dto: {
    title: string;
    bodyMarkdown: string;
    audienceKind: AnnouncementAudienceKind;
    audienceValues?: string[];
    eventStartAt?: string;
    eventEndAt?: string;
  }): void {
    try {
      assertTitleValid(dto.title);
      assertBodyMarkdownValid(dto.bodyMarkdown);
      assertAudienceValid(dto.audienceKind, dto.audienceValues ?? []);
      assertEventTimeValid(
        dto.eventStartAt ? new Date(dto.eventStartAt) : null,
        dto.eventEndAt ? new Date(dto.eventEndAt) : null,
      );
    } catch (err) {
      if (err instanceof AnnouncementContentValidationError) {
        throw validationFailed(err.message);
      }
      throw err;
    }
  }

  /** 受众解析：只选 `status='active'` 成员（卡文《权限矩阵》逐字："受众解析只选 ACTIVE 成员"）。 */
  private async resolveAudienceMemberIds(
    audienceKind: AnnouncementAudienceKind,
    audienceValues: string[],
    memberRepo: Repository<Member>,
  ): Promise<string[]> {
    if (audienceKind === "PUBLIC") {
      // PUBLIC 仅用于未来公开投影（PUB-1）的可见性标记，本卡广播受众语义上
      // 等同全体在职成员（无匿名投递对象）。
      const members = await memberRepo.find({ where: { status: "active" } });
      return members.map((m) => m.id);
    }
    if (audienceKind === "ALL_MEMBERS") {
      const members = await memberRepo.find({ where: { status: "active" } });
      return members.map((m) => m.id);
    }
    if (audienceKind === "DEPARTMENTS") {
      const members = await memberRepo.find({
        where: {
          status: "active",
          department: In(audienceValues as MemberDepartment[]),
        },
      });
      return members.map((m) => m.id);
    }
    // ROLES
    const members = await memberRepo.find({
      where: {
        status: "active",
        baseRole: In(audienceValues as MemberBaseRole[]),
      },
    });
    return members.map((m) => m.id);
  }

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

  /** 卡文《权限矩阵》逐字："指导老师/主席允许；部长/干事/纯 isSystemAdmin=403"。`computeRoleCodes()` 把 instructor/chair 两个 baseRole 都映射为同一 `"IC"` 码，`"DH"`/`"ST"`/纯 `"+SA"` 均不满足。 */
  private isChairOrInstructor(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("IC");
  }

  private assertChairOrInstructor(roleCodes: RoleCode[]): void {
    if (!this.isChairOrInstructor(roleCodes)) {
      throw forbiddenRole();
    }
  }
}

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
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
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
} from "./announcement-http-error.util";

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
    const [data, total] = await this.announcementRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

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

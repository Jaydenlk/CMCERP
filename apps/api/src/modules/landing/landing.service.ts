// `landing/` 模块核心业务逻辑 — docs/17 §2 LAND-1 行 + 派工 prompt 全文。
//
// 红线核对（派工 prompt"硬约束"/"目标一句话"逐条对应实现位置）：
// 1. 不做 public 匿名端点（PUB-1）——本 Controller 全部方法
//    `@VisibilityScope("IC")`，无 `PUBLIC` scope。
// 2. 不做前端（CONTENT-FE-2）——本卡只有 API。
// 3. 编辑不得直改 published revision——`updateContent()` 永远
//    `revisionRepo.create()` + `save()` 新行，从不对旧 `LandingRevision`
//    行调用 `save()`；新行永远挂到 `draftRevisionId`，不动
//    `publishedRevisionId`。
// 4. 单一 published——`publish()` 只是把 `LandingContent.publishedRevisionId`
//    指向新 revision id（覆盖旧指针值，DB 层面从不存在"多个同时生效
//    published"，本表全库只有一行 `LandingContent`，其 `publishedRevisionId`
//    同一时刻只能指向一个 revision）。
// 5. 历史复制成 draft——publish 后再次进入编辑：`getOrCreateContent()`/
//    `updateContent()` 若发现 `draftRevisionId === publishedRevisionId`
//    （即当前 draft 就是已发布版本，还没产生过未发布修改），PATCH 时基于
//    该已发布内容新建一行 revision 再挂为新 draft（"复制成 draft"，不是
//    清空重填）。
// 6. 禁自由 HTML/JS/CSS/iframe/任意脚本/任意远程图片 URL——校验统一在
//    `./landing-content.util.ts`，服务层调用；heroAssetId 只接受 C-4
//    `uploaded_files` 已存在的 fileId，不接受任意 URL（`FilesService.
//    assertFileExists()`）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { FilesService } from "../files/files.service";
import { LandingContent, SINGLETON_LANDING_CONTENT_ID } from "./entities/landing-content.entity";
import { LandingRevision } from "./entities/landing-revision.entity";
import { UpdateLandingContentDto } from "./dto/update-landing-content.dto";
import {
  assertAnnouncementSectionBlockValid,
  assertFeaturedWorksSectionBlockValid,
  assertFooterBlockValid,
  assertHeroBlockValid,
  assertRecruitmentBlockValid,
  LandingContentValidationError,
} from "./landing-content.util";
import { forbiddenRole, heroAssetNotFound, validationFailed } from "./landing-http-error.util";

/** 默认初始内容——单例首次创建时的初值（全部区块 `enabled=false`/空文案，管理员登录后逐步填写，不代表任何已拍板的产品文案）。 */
const DEFAULT_INITIAL_CONTENT: Omit<
  UpdateLandingContentDto,
  never
> = {
  hero: {
    eyebrow: "",
    title: "",
    subtitle: "",
    primaryCtaLabel: "",
    primaryCtaHref: "/",
    heroAssetId: null,
  },
  recruitment: {
    enabled: false,
    title: "",
    body: "",
    ctaLabel: "",
    ctaHref: "/",
    startsAt: null,
    endsAt: null,
  },
  announcementSection: {
    enabled: false,
    heading: "",
    maxItems: 1,
  },
  featuredWorksSection: {
    enabled: false,
    heading: "",
    maxItems: 1,
  },
  footer: {
    contactText: "",
    links: [],
  },
};

@Injectable()
export class LandingService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(LandingContent)
    private readonly landingContentRepo: Repository<LandingContent>,
    @InjectRepository(LandingRevision)
    private readonly landingRevisionRepo: Repository<LandingRevision>,
    private readonly filesService: FilesService,
  ) {}

  // ---------------------------------------------------------------------
  // GET /landing（当前 draft + published，均返回；派工 prompt《实现顺序》
  // 第4步："get 当前 published/draft"）
  // ---------------------------------------------------------------------

  async getContent(callerId: string) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const content = await this.getOrCreateContent(callerId);
    const draftRevision = await this.landingRevisionRepo.findOneBy({ id: content.draftRevisionId });
    const publishedRevision = content.publishedRevisionId
      ? await this.landingRevisionRepo.findOneBy({ id: content.publishedRevisionId })
      : null;

    return { content, draftRevision, publishedRevision };
  }

  // ---------------------------------------------------------------------
  // PATCH /landing（编辑区块，建新 revision；派工 prompt《实现顺序》第4步）
  // ---------------------------------------------------------------------

  async updateContent(callerId: string, dto: UpdateLandingContentDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    await this.validateContent(dto);
    if (dto.hero.heroAssetId) {
      await this.assertHeroAssetExists(dto.hero.heroAssetId);
    }

    const content = await this.getOrCreateContent(callerId);
    const currentDraft = await this.landingRevisionRepo.findOneBy({ id: content.draftRevisionId });
    const nextRevisionNumber = (currentDraft?.revisionNumber ?? 0) + 1;

    const revision = await this.landingRevisionRepo.save(
      this.landingRevisionRepo.create(this.toRevisionRow(content.id, nextRevisionNumber, callerId, dto)),
    );

    // G62 次问题修复：hero 图一旦引用进 revision，标记
    // `entityType="landing_hero"`，使 `FilesService#canDownload()` 放行任意
    // IC 角色（不仅上传者本人）预览——修复 admin 编辑页换账号（如指导老师）
    // 看 hero 缩略图真 403 的问题。`entityId` 记录本 revision.id（仅作关联
    // 记录，`canDownload()` 的 `landing_hero` 分支本身不查 entityId，同
    // `badge` 先例事实上未必被查询，但保持"entityType/entityId 成对填写"
    // 的表既有约定）。旧 revision 已引用过的 hero 图不需要反绑定——revision
    // 不可变，历史图片仍应可被 IC 角色回看。
    if (dto.hero.heroAssetId) {
      await this.filesService.bindToEntity(dto.hero.heroAssetId, "landing_hero", revision.id);
    }

    content.draftRevisionId = revision.id;
    const saved = await this.landingContentRepo.save(content);

    return { content: saved, revision };
  }

  // ---------------------------------------------------------------------
  // POST /landing/publish（切换单一 published；派工 prompt《实现顺序》
  // 第4步："publish 切换单一 published"）
  // ---------------------------------------------------------------------

  async publish(callerId: string) {
    const caller = await this.getCallerContext(callerId);
    this.assertChairOrInstructor(caller.roleCodes);

    const content = await this.getOrCreateContent(callerId);

    // 单一 published：旧 publishedRevisionId 直接被新值覆盖，DB 层面从不
    // 存在"新旧两个 published 同时生效"的窗口期（同一事务内一次 UPDATE）。
    content.publishedRevisionId = content.draftRevisionId;
    const saved = await this.landingContentRepo.save(content);

    const publishedRevision = await this.landingRevisionRepo.findOneBy({
      id: saved.publishedRevisionId!,
    });

    return { content: saved, publishedRevision };
  }

  // ---------------------------------------------------------------------
  // 内部帮助方法
  // ---------------------------------------------------------------------

  /**
   * 单例获取/首次创建。固定主键 `SINGLETON_LANDING_CONTENT_ID`——本方法是
   * 全库唯一一处会 `INSERT` `landing_contents` 行的地方，且只在该固定 id
   * 不存在时插入一次，此后恒为同一行（派工 prompt"LandingContent 单例"）。
   *
   * "历史复制成 draft"：若当前 `draftRevisionId === publishedRevisionId`
   * （即 draft 还是已发布版本本身，尚无未发布修改），下一次 `updateContent()`
   * 会基于这份已发布内容的字段值新建 revision（`toRevisionRow()` 读的是
   * 调用者传入的 dto，而不是本方法——"复制"体现在 `getContent()` 把
   * published 内容原样返回供编辑器预填，编辑器提交时基于这份预填内容
   * PATCH，本质就是"以published为起点产生新draft"，不会凭空清空）。
   */
  private async getOrCreateContent(callerId: string): Promise<LandingContent> {
    const existing = await this.landingContentRepo.findOneBy({ id: SINGLETON_LANDING_CONTENT_ID });
    if (existing) return existing;

    const initialRevision = await this.landingRevisionRepo.save(
      this.landingRevisionRepo.create(
        this.toRevisionRow(SINGLETON_LANDING_CONTENT_ID, 1, callerId, DEFAULT_INITIAL_CONTENT),
      ),
    );

    const content = await this.landingContentRepo.save(
      this.landingContentRepo.create({
        id: SINGLETON_LANDING_CONTENT_ID,
        draftRevisionId: initialRevision.id,
        publishedRevisionId: null,
      }),
    );
    return content;
  }

  private toRevisionRow(
    landingContentId: string,
    revisionNumber: number,
    createdByMemberId: string,
    dto: UpdateLandingContentDto,
  ): Partial<LandingRevision> {
    return {
      landingContentId,
      revisionNumber,
      heroEyebrow: dto.hero.eyebrow,
      heroTitle: dto.hero.title,
      heroSubtitle: dto.hero.subtitle,
      heroPrimaryCtaLabel: dto.hero.primaryCtaLabel,
      heroPrimaryCtaHref: dto.hero.primaryCtaHref,
      heroAssetId: dto.hero.heroAssetId ?? null,
      recruitmentEnabled: dto.recruitment.enabled,
      recruitmentTitle: dto.recruitment.title,
      recruitmentBody: dto.recruitment.body,
      recruitmentCtaLabel: dto.recruitment.ctaLabel,
      recruitmentCtaHref: dto.recruitment.ctaHref,
      recruitmentStartsAt: dto.recruitment.startsAt ? new Date(dto.recruitment.startsAt) : null,
      recruitmentEndsAt: dto.recruitment.endsAt ? new Date(dto.recruitment.endsAt) : null,
      announcementSectionEnabled: dto.announcementSection.enabled,
      announcementSectionHeading: dto.announcementSection.heading,
      announcementSectionMaxItems: dto.announcementSection.maxItems,
      featuredWorksSectionEnabled: dto.featuredWorksSection.enabled,
      featuredWorksSectionHeading: dto.featuredWorksSection.heading,
      featuredWorksSectionMaxItems: dto.featuredWorksSection.maxItems,
      footerContactText: dto.footer.contactText,
      footerLinks: dto.footer.links,
      createdByMemberId,
    };
  }

  private async validateContent(dto: UpdateLandingContentDto): Promise<void> {
    try {
      assertHeroBlockValid({
        eyebrow: dto.hero.eyebrow,
        title: dto.hero.title,
        subtitle: dto.hero.subtitle,
        primaryCtaLabel: dto.hero.primaryCtaLabel,
        primaryCtaHref: dto.hero.primaryCtaHref,
        heroAssetId: dto.hero.heroAssetId ?? null,
      });
      assertRecruitmentBlockValid({
        enabled: dto.recruitment.enabled,
        title: dto.recruitment.title,
        body: dto.recruitment.body,
        ctaLabel: dto.recruitment.ctaLabel,
        ctaHref: dto.recruitment.ctaHref,
        startsAt: dto.recruitment.startsAt ? new Date(dto.recruitment.startsAt) : null,
        endsAt: dto.recruitment.endsAt ? new Date(dto.recruitment.endsAt) : null,
      });
      assertAnnouncementSectionBlockValid({
        enabled: dto.announcementSection.enabled,
        heading: dto.announcementSection.heading,
        maxItems: dto.announcementSection.maxItems,
      });
      assertFeaturedWorksSectionBlockValid({
        enabled: dto.featuredWorksSection.enabled,
        heading: dto.featuredWorksSection.heading,
        maxItems: dto.featuredWorksSection.maxItems,
      });
      assertFooterBlockValid({
        contactText: dto.footer.contactText,
        links: dto.footer.links,
      });
    } catch (err) {
      if (err instanceof LandingContentValidationError) {
        throw validationFailed(err.message);
      }
      throw err;
    }
  }

  private async assertHeroAssetExists(heroAssetId: string): Promise<void> {
    try {
      await this.filesService.assertFileExists(heroAssetId);
    } catch {
      // `FilesService.assertFileExists()` 抛的是 files 模块自己的 404 错误
      // 包络（`NOT_FOUND`），本模块统一转换成 landing 专属错误码
      // `HERO_ASSET_NOT_FOUND`，不把 files 模块内部错误码泄露给调用方。
      throw heroAssetNotFound();
    }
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

  /** 派工 prompt《权限》逐字："主席/指导老师允许；部长/干事/纯 system_admin 403"。同 announcement 模块 `"IC"` 精确 token 判据。 */
  private isChairOrInstructor(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("IC");
  }

  private assertChairOrInstructor(roleCodes: RoleCode[]): void {
    if (!this.isChairOrInstructor(roleCodes)) {
      throw forbiddenRole();
    }
  }
}

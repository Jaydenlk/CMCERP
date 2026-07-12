// `LandingRevision`（landing 页面固定区块内容，不可变）实体 —
// docs/17 §2 LAND-1 行 + 派工 prompt《固定区块》逐字。
//
// 不可变（immutable）：一旦写入，本表任何行都不会被 UPDATE——`PATCH
// /landing`（编辑区块）的语义是"新建一行 revisionNumber+1 挂到 draft
// 指针"，绝不修改旧行（同 `../announcement/entities/announcement-revision.entity.ts`
// 头部注释同一约定，`LandingContent.publishedRevisionId` 指向的行永不再变）。
//
// 五个固定区块（派工 prompt 逐字，字段/长度上限写死，禁增减字段）：
// - Hero：eyebrow≤40/title≤60/subtitle≤200/primaryCtaLabel≤20/
//   primaryCtaHref(internalPath|httpsUrl)/heroAssetId(uuid|null，
//   须校验对应 C-4 `uploaded_files` 存在)
// - Recruitment：enabled/title≤60/body≤500/ctaLabel≤20/
//   ctaHref(internalPath|httpsUrl)/startsAt/endsAt(datetime|null)
// - AnnouncementSection：enabled/heading≤40/maxItems(int 1..6)
//   （数据源固定为 PUBLIC 公告，编辑者不能手填公告副本——本实体不存放
//   任何公告文本字段，只存布尔开关+标题+条数上限）
// - FeaturedWorksSection：enabled/heading≤40/maxItems(int 1..12)
//   （数据源固定为 published+publicVisible 作品，同上不存放作品副本）
// - Footer：contactText≤120/links(Array<{label≤20,href}> 最多5个)
//
// 校验（超长拒/HTML拒/javascript:URL拒/heroAssetId非法拒）统一在
// `../landing-content.util.ts`，服务层调用，不在实体层重复实现（同
// announcement 模块设计分工）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** Footer 链接项——`links` 列（jsonb 数组）里单个元素的形状，字面量结构，非独立实体（派工 prompt："links:Array<{label≤20,href}> 最多5个"）。 */
export interface LandingFooterLink {
  label: string;
  href: string;
}

@Entity("landing_revisions")
@Index("idx_landing_revisions_content_revision", ["landingContentId", "revisionNumber"], {
  unique: true,
})
export class LandingRevision {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 所属 `LandingContent` 单例行 id（非 FK 列本身建约束——FK 见迁移文件，此处仅字段声明）。 */
  @Column({ type: "uuid" })
  landingContentId!: string;

  @Column({ type: "int" })
  revisionNumber!: number;

  // ---- Hero 区块 ----
  @Column({ type: "varchar", length: 40 })
  heroEyebrow!: string;

  @Column({ type: "varchar", length: 60 })
  heroTitle!: string;

  @Column({ type: "varchar", length: 200 })
  heroSubtitle!: string;

  @Column({ type: "varchar", length: 20 })
  heroPrimaryCtaLabel!: string;

  @Column({ type: "varchar", length: 2048 })
  heroPrimaryCtaHref!: string;

  /** C-4 `uploaded_files.id` 引用，可空；存在性由服务层调用 `FilesService.assertFileExists()` 校验，不建 DB FK（`uploaded_files` 允许被上传后从未引用，且本卡不参与其生命周期管理，同 `borrow_record`/`timetable_submission` 等既有引用方式一致：仅存 uuid 字符串,不建外键约束）。 */
  @Column({ type: "uuid", nullable: true })
  heroAssetId!: string | null;

  // ---- Recruitment 区块 ----
  @Column({ type: "boolean" })
  recruitmentEnabled!: boolean;

  @Column({ type: "varchar", length: 60 })
  recruitmentTitle!: string;

  @Column({ type: "varchar", length: 500 })
  recruitmentBody!: string;

  @Column({ type: "varchar", length: 20 })
  recruitmentCtaLabel!: string;

  @Column({ type: "varchar", length: 2048 })
  recruitmentCtaHref!: string;

  @Column({ type: "timestamptz", nullable: true })
  recruitmentStartsAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  recruitmentEndsAt!: Date | null;

  // ---- AnnouncementSection 区块 ----
  @Column({ type: "boolean" })
  announcementSectionEnabled!: boolean;

  @Column({ type: "varchar", length: 40 })
  announcementSectionHeading!: string;

  @Column({ type: "int" })
  announcementSectionMaxItems!: number;

  // ---- FeaturedWorksSection 区块 ----
  @Column({ type: "boolean" })
  featuredWorksSectionEnabled!: boolean;

  @Column({ type: "varchar", length: 40 })
  featuredWorksSectionHeading!: string;

  @Column({ type: "int" })
  featuredWorksSectionMaxItems!: number;

  // ---- Footer 区块 ----
  @Column({ type: "varchar", length: 120 })
  footerContactText!: string;

  /** 最多 5 个 `{label≤20,href}`，长度/形状在 `../landing-content.util.ts` 校验。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  footerLinks!: LandingFooterLink[];

  @Column({ type: "uuid" })
  createdByMemberId!: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;
}

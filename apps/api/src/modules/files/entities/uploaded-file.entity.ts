// `UploadedFile`（本地磁盘上传文件元数据）实体 — 《任务卡》C-4（docs/17 §2
// 波C）用户 P-2b 拍板：不走 OSS，本地盘存储，签字能力砍除。
//
// 存储约定：二进制内容落盘在 `UPLOAD_DIR`（env，默认 `./uploads`），磁盘文件名
// 用 `objectKey`（随机 uuid，与本行 `id` 相同值，不含原始文件名/个人信息，见
// `files.service.ts` `saveToDisk()`）；本表只存元数据，不存二进制内容本身。
//
// `entityType`/`entityId` 是"业务附件引用"的关联字段（可空，上传时或稍后
// 引用业务实体时才绑定，见《任务卡》C-4 目标"四附件接线"）：
//   - `borrow_record`      → `BorrowRecord.conditionPhotoAttachment`（领用照片）
//   - `timetable_submission` → `TimetableSubmission.rawImageAttachment`（课表截图）
//   - `recruitment_application` → 见 `../../recruitment/recruitment.service.ts`
//     头部注释红线："系统只读同步飞书表单原始字段（含 `photoAttachment`），
//     不允许系统侧回写"——本地上传文件**不写入** `RecruitmentApplication`
//     实体字段，本枚举值仅保留供 `entityType` 字面量完整性与未来若有独立
//     本地上传路径时使用；当前无该实体的写入口（交付报告"四接线处置说明"
//     已登记，不在本卡自行打通，STOP 条件已核对不构成"需大改实体"，因为
//     根本没有改实体，只是不提供写入口）。
//   - `badge`              → `Badge.iconAttachment`（徽章图标）
//   - `landing_hero`       → `LandingRevision.heroAssetId`（G62 landing 宣传
//     页 hero 背景图）。可见性判据与其余四类不同：不是"归属人本人恒可见"
//     模型（landing 图没有单一归属人），而是"IC 角色（chair/instructor）
//     恒可见"——同 `../../landing/landing.controller.ts` 整个模块
//     `@VisibilityScope("IC")` 一致判据（有权编辑 landing 的账号才能预览
//     hero 缩略图，含还未 publish 的草稿图，供 admin 编辑页预览用；公众端
//     匿名查看已发布 hero 图走独立的
//     `../../public/public.controller.ts` `GET public/landing/hero`，不经过
//     本表鉴权）。绑定时机见 `../../landing/landing.service.ts`
//     `updateContent()` 调用 `bindToEntity()`。
export type UploadedFileEntityType =
  | "borrow_record"
  | "timetable_submission"
  | "recruitment_application"
  | "badge"
  | "landing_hero";

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { Member } from "../../org/entities/member.entity";

@Entity("uploaded_files")
@Index("idx_uploaded_files_entity", ["entityType", "entityId"])
@Index("idx_uploaded_files_uploader", ["uploaderMemberId"])
export class UploadedFile {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /**
   * 磁盘文件名（不含目录），值恒等于 `id`（迁移生成后由服务层落盘时写入，
   * 与主键同值——随机 uuid，不含原始文件名/扩展名/任何个人信息，见任务卡
   * 判据"objectKey 无个人信息"）。独立列而非直接复用 `id` 是为将来更换
   * 磁盘命名策略预留余地（不强绑定"文件名=主键"这一实现细节）。
   */
  @Column({ type: "varchar", length: 100 })
  objectKey!: string;

  /** 原始文件名，仅作展示用途，不参与磁盘路径拼接（防路径穿越，见 `files.service.ts`）。 */
  @Column({ type: "varchar", length: 255 })
  originalName!: string;

  @Column({ type: "varchar", length: 100 })
  mimeType!: string;

  @Column({ type: "bigint" })
  sizeBytes!: number;

  @Column({ type: "uuid" })
  uploaderMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "uploaderMemberId" })
  uploader!: Member;

  /** 关联业务实体类型，可空——上传时未必已知归属（先传后引用，见《任务卡》C-4）。 */
  @Column({
    type: "enum",
    enum: ["borrow_record", "timetable_submission", "recruitment_application", "badge", "landing_hero"],
    enumName: "uploaded_file_entity_type_enum",
    nullable: true,
  })
  entityType!: UploadedFileEntityType | null;

  /** 关联业务实体 id，可空，与 `entityType` 同时填写或同时为空（应用层校验，见 `files.service.ts`）。 */
  @Column({ type: "uuid", nullable: true })
  entityId!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;
}

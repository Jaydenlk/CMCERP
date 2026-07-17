// `Project`（项目/专项小组）实体 — 《数据模型》§6.1（PRD §4.4）。
//
// trap-8 提示（《任务卡》§0.3，禁止触碰清单第1条，逐字）：本实体 `department`
// 取值集合含 `joint`（`photo`/`video`/`joint`），与 `Member.department`
// （仅 `photo`/`video`，见 `../../org/entities/member.entity.ts`）取值不同，
// 两者禁止共享同一 TS 类型/pg 枚举定义——本文件独立声明
// `ProjectDepartment`/`project_department_enum`，不导入 `MemberDepartment`。
//
// trap-1 提示：`status` 字段同名出现在十余个实体上但各自状态机独立；本实体
// `status` 的唯一状态机守卫见 `../project-state-machine.ts`，禁止在业务代码
// 任意位置直写本枚举值绕过 `assertProjectStatusTransition()`。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { ProjectMember } from "./project-member.entity";
import { Task } from "../../task/entities/task.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { KnowledgeItem } from "../../knowledge/entities/knowledge-item.entity";

/** 《数据模型》§6.1：`photo`/`video`/`joint`（联合项目，跨部门），故意不复用 `MemberDepartment`（见文件头 trap-8 提示）。 */
export type ProjectDepartment = "photo" | "video" | "joint";

/**
 * 《数据模型》§6.1.1 状态机取值集合：
 * `active`（进行中）--结项复盘完成--> `closed`（已结项）
 * `closed` --超过留存期归档--> `archived`（终态）
 * 判据：`closed` 迁移前必须校验项目下全部 `Task.status` 属于终态集合
 * （`completed`/`archived`/`cancelled`），否则拒绝结项——该判据发生在
 * `project.service.ts` 服务层（需要联表 `Task`），`../project-state-machine.ts`
 * 只负责"结构上是否是一条已定义的弧"这一纯函数判断，两者职责分离，与
 * `task-state-machine.ts`/`task.service.ts` 的分工方式一致。
 */
export type ProjectStatus = "active" | "closed" | "archived";

@Entity("projects")
@Index("idx_projects_department_status", ["department", "status"])
@Index("idx_projects_public_projection", ["published", "publicVisible", "startAt"])
export class Project {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "varchar", length: 200 })
  name!: string;

  @Column({ type: "text", nullable: true })
  goal!: string | null;

  @Column({
    type: "enum",
    enum: ["photo", "video", "joint"],
    enumName: "project_department_enum",
  })
  department!: ProjectDepartment;

  @Column({ type: "date" })
  startAt!: Date;

  @Column({ type: "date" })
  endAt!: Date;

  /** 唯一状态写入入口：`../project-state-machine.ts` 的 `assertProjectStatusTransition()`。 */
  @Column({
    type: "enum",
    enum: ["active", "closed", "archived"],
    enumName: "project_status_enum",
    default: "active",
  })
  status!: ProjectStatus;

  /** D2-A：结项状态与公开发布状态独立。 */
  @Column({ type: "boolean", default: false })
  published!: boolean;

  /** D2-A：公开投影的独立可见开关。 */
  @Column({ type: "boolean", default: false })
  publicVisible!: boolean;

  /**
   * G57：作品封面（landing 作品墙"作品封面/片子截帧"）。C-4 `uploaded_files.id`
   * 引用，可空；存在性由服务层调用 `FilesService.assertFileExists()` 校验，
   * 不建 DB FK——与 `../../landing/entities/landing-revision.entity.ts`
   * `heroAssetId` 同一先例（单张公开展示图片引用，非 `borrow_record`/`badge`
   * 那种多图 `text[]` 附件惯例，因为封面语义上恒为单张）。是否对外可见（匿名
   * 公开投影）恒由 `published`/`publicVisible` 双条件把关，与 D2 既有规则
   * 完全一致，不新增独立可见性开关（见 `../../public/public-query.reader.ts`
   * `listWorks()`/`getWorkCoverFileId()`）。
   */
  @Column({ type: "uuid", nullable: true })
  coverAssetId!: string | null;

  /**
   * 结项报告存入知识库（PRD §4.4"结项报告可由 Bot 生成并存入知识库"）。
   * 《数据模型》§6.1 第 362 行：`wrapupReportKnowledgeItemId | LINK →
   * KnowledgeItem | 结项后选填`。T24 落地 `KnowledgeItem` 后补充本
   * `@ManyToOne` 关系 + FK（`ON DELETE SET NULL`——知识条目被清理不应连坐
   * 让项目结项记录本身失效，同 `TaskChecklistItem.sourceKnowledgeItemId`
   * 的既有处理先例，见
   * `../../task/entities/task-checklist-item.entity.ts`），FK 约束在
   * `../../../migrations/1783135000000-add-project-wrapup-knowledge-fk.ts`
   * 内以 `ALTER TABLE` 追加到既有 `projects` 表（本卡此前续跑遗漏了这一处
   * 同批"预留给 T24"的桩点，见 `AUDIT-T24.md` FAIL 项，此处补齐）。
   */
  @Column({ type: "uuid", nullable: true })
  wrapupReportKnowledgeItemId!: string | null;

  @ManyToOne(() => KnowledgeItem, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "wrapupReportKnowledgeItemId" })
  wrapupReportKnowledgeItem!: KnowledgeItem | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;

  // 关系（《数据模型》§6.1"关系"行，与 `../../org/entities/member.entity.ts`
  // 既有的双向 `@OneToMany`/`@ManyToOne` 风格保持一致；`entities.ts` 已随本
  // 任务补齐 `Project`/`ProjectMember` 两项，装配期不会遗漏本文件引入的
  // 关系元数据，不复现该文件头部记录的历史事故）：

  /** 一对多 `ProjectMember`（`./project-member.entity.ts`）。 */
  @OneToMany(() => ProjectMember, (member) => member.project)
  members!: ProjectMember[];

  /**
   * 一对多 `Task`——本任务硬性回填义务之外的关系补齐：`Task.projectId` 此前
   * （T12）因 `Project` 实体未落地而只声明裸 `uuid` 列，本任务落地
   * `Project` 后按该实体注释约定补上 `@ManyToOne`/FK（详见
   * `../../task/entities/task.entity.ts` 与交付报告"回填"一节）。
   */
  @OneToMany(() => Task, (task) => task.project)
  tasks!: Task[];

  /**
   * 一对多 `RoleAssignment`（项目组长）——两处硬性回填义务之一：
   * `RoleAssignment.scopeProjectId` 此前（T02）因 `Project` 实体未落地而只
   * 声明裸 `uuid` 列、无 FK，本任务补齐（详见
   * `../../org/entities/role-assignment.entity.ts` 与交付报告"回填"一节）。
   */
  @OneToMany(() => RoleAssignment, (roleAssignment) => roleAssignment.scopeProject)
  roleAssignments!: RoleAssignment[];
}

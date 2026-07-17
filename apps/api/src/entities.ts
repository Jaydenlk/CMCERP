// 应用运行期（`app.module.ts` 的 `TypeOrmModule`）与 migration CLI
// （`data-source.ts`）共用的实体全集 — 单一事实源。
//
// 背景（TASM 任务侦察阶段发现的装配缺陷，见交付报告"暴露并修复的装配缺陷
// 清单"）：`data-source.ts` 曾在 T05 前发生过"漏登记 task/ 模块五个实体"的
// 历史事故（见该文件头部注释）。本任务把 `PrivacyModule`/`AuthModule`/
// `OrgModule` 接入 `AppModule` 时，最初尝试用 `TypeOrmModule.forRootAsync({
// autoLoadEntities: true })`（仅自动收集各模块 `TypeOrmModule.forFeature()`
// 注册过的实体）——本地真实联调复现同一类问题：`org.module.ts` 的
// `forFeature` 注册了 `Task` 但未注册 `Task.taskType` 关系指向的 `TaskType`，
// 启动期抛出 "Entity metadata for Task#taskType was not found"。
// `Member` 实体又有 `skills`/`roleAssignments`/`imAccountBindings`/
// `timetableSlots` 四个反向 `@OneToMany`，任何装配 `Member` 的模块都隐式要求
// `MemberSkill`/`RoleAssignment`/`ImAccountBinding`/`TimetableSlot` 一并加载，
// 但没有任何单一业务模块的 `forFeature` 覆盖这四者的并集——`autoLoadEntities`
// 这种"由各模块各自登记、运行期自动拼接"的隐式约定，在多模块并行开发场景下
// 天然脆弱（依赖"每个模块都记得登记自己关系链上的全部实体"，任一模块遗漏
// 即启动期报错）。
//
// 改为本文件显式维护的全量清单，供 `data-source.ts`（migration CLI）与
// `app.module.ts`（运行期 `TypeOrmModule.forRootAsync`）共同引用同一份定义，
// 从根本上消除"迁移侧知道但运行期不知道"或反过来的清单分叉；新增实体只需
// 在本文件补一行，两处消费方自动同步，不依赖开发者记得同步维护两份清单。
import { Member } from "./modules/org/entities/member.entity";
import { MemberSkill } from "./modules/org/entities/member-skill.entity";
import { RoleAssignment } from "./modules/org/entities/role-assignment.entity";
import { ImAccountBinding } from "./modules/org/entities/im-account-binding.entity";
import { TimetableSlot } from "./modules/org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "./modules/org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "./modules/org/timetable/entities/availability-override.entity";
import { InviteCode } from "./modules/auth/entities/invite-code.entity";
import { InviteCodeUsageRecord } from "./modules/auth/entities/invite-code-usage-record.entity";
import { TaskType } from "./modules/task/entities/task-type.entity";
import { Task } from "./modules/task/entities/task.entity";
import { TaskAssignment } from "./modules/task/entities/task-assignment.entity";
import { TaskStateLog } from "./modules/task/entities/task-state-log.entity";
import { TaskChecklistItem } from "./modules/task/entities/task-checklist-item.entity";
import { AuditLog } from "./modules/privacy/entities/audit-log.entity";
import { DataRetentionConfig } from "./modules/privacy/entities/data-retention-config.entity";
import { ApprovalRecord } from "./modules/approval/entities/approval-record.entity";
import { HandoffPacket } from "./modules/handoff/entities/handoff-packet.entity";
import { HoldingTraceRecord } from "./modules/handoff/entities/holding-trace-record.entity";
import { Project } from "./modules/project/entities/project.entity";
import { ProjectMember } from "./modules/project/entities/project-member.entity";
import { NotificationRule } from "./modules/notification/entities/notification-rule.entity";
import { NotificationRecord } from "./modules/notification/entities/notification-record.entity";
import { EscalationRecord } from "./modules/notification/entities/escalation-record.entity";
import { AnnouncementDeliveryAttempt } from "./modules/notification/entities/announcement-delivery-attempt.entity";
import { AnnouncementInAppNotification } from "./modules/notification/entities/announcement-in-app-notification.entity";
import { EquipmentCategory } from "./modules/equipment/entities/equipment-category.entity";
import { Equipment } from "./modules/equipment/entities/equipment.entity";
import { BorrowRecord } from "./modules/equipment/entities/borrow-record.entity";
import { ContributionLedgerEntry } from "./modules/contribution/entities/contribution-ledger-entry.entity";
import { ContributionWeightConfig } from "./modules/contribution/entities/contribution-weight-config.entity";
import { Badge } from "./modules/contribution/entities/badge.entity";
import { MemberBadge } from "./modules/contribution/entities/member-badge.entity";
import { KnowledgeItem } from "./modules/knowledge/entities/knowledge-item.entity";
import { DutyRosterEntry } from "./modules/schedule/entities/duty-roster-entry.entity";
import { RecruitmentApplication } from "./modules/recruitment/entities/recruitment-application.entity";
import { ConversationSession } from "./modules/bot/entities/conversation-session.entity";
import { ConversationMessage } from "./modules/bot/entities/conversation-message.entity";
import { BotActionLog } from "./modules/bot/entities/bot-action-log.entity";
import { Delegation } from "./modules/bot/delegation/entities/delegation.entity";
import { Announcement } from "./modules/announcement/entities/announcement.entity";
import { AnnouncementRevision } from "./modules/announcement/entities/announcement-revision.entity";
import { AnnouncementPublication } from "./modules/announcement/entities/announcement-publication.entity";
import { AnnouncementRecipient } from "./modules/announcement/entities/announcement-recipient.entity";
import { UploadedFile } from "./modules/files/entities/uploaded-file.entity";
import { LandingContent } from "./modules/landing/entities/landing-content.entity";
import { LandingRevision } from "./modules/landing/entities/landing-revision.entity";
import { TaskSyncBinding } from "./modules/task-sync/entities/task-sync-binding.entity";
import { SyncOutbox } from "./modules/task-sync/entities/sync-outbox.entity";
import { SyncRun } from "./modules/task-sync/entities/sync-run.entity";
import { SyncConflict } from "./modules/task-sync/entities/sync-conflict.entity";
import { SyncSnapshot } from "./modules/task-sync/entities/sync-snapshot.entity";
import { SyncBatch } from "./modules/task-sync/entities/sync-batch.entity";
import { SyncIncident } from "./modules/task-sync/entities/sync-incident.entity";
import { SyncConflictResolution } from "./modules/task-sync/entities/sync-conflict-resolution.entity";
import { MemberWechatBinding } from "./modules/im-gateway/wechat/entities/member-wechat-binding.entity";

export const ALL_ENTITIES = [
  Member,
  MemberSkill,
  RoleAssignment,
  ImAccountBinding,
  TimetableSlot,
  TimetableSubmission,
  AvailabilityOverride,
  InviteCode,
  InviteCodeUsageRecord,
  TaskType,
  Task,
  TaskAssignment,
  TaskStateLog,
  TaskChecklistItem,
  AuditLog,
  DataRetentionConfig,
  ApprovalRecord,
  HandoffPacket,
  HoldingTraceRecord,
  // T19 新增（项目域）——`Task#project`/`RoleAssignment#scopeProject` 两个
  // 反向关系此次一并补齐（见 `task.entity.ts`/`role-assignment.entity.ts`
  // 头部注释"T19 回填"），装配运行期缺失 `Project` 元数据会复现本文件头部
  // 注释记录的同类历史事故（"Entity metadata for X#y was not found"），故
  // 与 `Project`/`ProjectMember` 同批登记，不遗漏。
  Project,
  ProjectMember,
  // T34 新增（notification 域，《数据模型》§11）：
  NotificationRule,
  NotificationRecord,
  EscalationRecord,
  // T18 新增（设备域，《数据模型》§7）：
  EquipmentCategory,
  Equipment,
  BorrowRecord,
  // T20 新增（贡献度域，《数据模型》§8）：
  ContributionLedgerEntry,
  ContributionWeightConfig,
  Badge,
  MemberBadge,
  // T24 新增（知识库域，《数据模型》§9）：`TaskChecklistItem#sourceKnowledgeItem`
  // 反向关系一并回填（见 `task-checklist-item.entity.ts` 头部注释），同
  // `Project`/`ApprovalRecord` 等既有"晚到实体反向补关系"先例。
  KnowledgeItem,
  // T26 新增（排班与日程域，《接口》§3.9，PRD §4.11；数据模型文档本身
  // 未登记本域实体，详见 `modules/schedule/entities/duty-roster-entry.entity.ts`
  // 头部注释"文档缺口说明"）：
  DutyRosterEntry,
  // T39 新增（招新与邀请码域，《数据模型》§12）：`InviteCode`/
  // `InviteCodeUsageRecord` 已由 T03 登记在本清单（见上方 `auth` 分组），
  // 本域只新增 `RecruitmentApplication` 一个实体，`recruitment/` 模块直接
  // 导入既有 `InviteCode`（见 `modules/recruitment/recruitment.module.ts`
  // 头部注释"归属决定"），不重复登记。
  RecruitmentApplication,
  // T28 新增（ChatBot 对话域，《数据模型》§10）：
  ConversationSession,
  ConversationMessage,
  BotActionLog,
  // T48a 新增（代理式多方沟通/委托域，docs/09-T48-代理式多方沟通-设计.md §3.1；
  // 《数据模型》本身未收录，本域是设计定稿后新增，权威来源见 docs/09）：
  Delegation,
  // ANN-1 新增（公告域：Announcement/Revision/Publication/Recipient outbox，
  // docs/17 §4）：
  Announcement,
  AnnouncementRevision,
  AnnouncementPublication,
  AnnouncementRecipient,
  // ANN-2 新增（公告投递子系统，docs/17d §6.2/§6.3：细分投递记录+站内落库）：
  AnnouncementDeliveryAttempt,
  AnnouncementInAppNotification,
  // C-4 新增（本地磁盘上传域，docs/17 §2 波C）：
  UploadedFile,
  // LAND-1 新增（landing 内容域：LandingContent 单例指针+LandingRevision
  // 不可变，docs/17 §2 批次2）：
  LandingContent,
  LandingRevision,
  TaskSyncBinding,
  SyncOutbox,
  SyncRun,
  SyncConflict,
  SyncSnapshot,
  SyncBatch,
  SyncIncident,
  SyncConflictResolution,
  // W1 新增（微信个人号 ClawBot 网关，docs/26 §W1"扫码即绑定"）：
  MemberWechatBinding,
] as const;

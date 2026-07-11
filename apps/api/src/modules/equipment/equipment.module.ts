// `equipment/` 模块装配 — 与 `task/`/`project/` 同样的接入约定，唯一区别
// （leader 派工要求，见《任务卡》T18 goal 第3条）：本模块**主动**接入
// `apps/api/src/app.module.ts`（其余并行任务的模块留给 leader 合并阶段
// 收口，本卡由派工方直接要求自证真实 DI 装配无报错，故在本 worktree 内
// 提前接线）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { EquipmentCategory } from "./entities/equipment-category.entity";
import { Equipment } from "./entities/equipment.entity";
import { BorrowRecord } from "./entities/borrow-record.entity";
import { PrivacyModule } from "../privacy/privacy.module";
import { ApprovalModule } from "../approval/approval.module";
import { FilesModule } from "../files/files.module";
import { EquipmentController } from "./equipment.controller";
import { EquipmentService } from "./equipment.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([Member, RoleAssignment, EquipmentCategory, Equipment, BorrowRecord]),
    PrivacyModule,
    // 《接口》§3.5 行7/8：approve/reject 端点写 `ApprovalRecord` 复用
    // `ApprovalService`（同 `../task/task.module.ts` 复用方式，不自建独立
    // 审批状态机）。
    ApprovalModule,
    // C-4（docs/17 §2 波C）"四附件接线"：`conditionPhotoAttachment` 引用的
    // fileId 存在性校验复用 `FilesService.assertFileExists()`，不自建重复
    // 校验逻辑。
    FilesModule,
  ],
  controllers: [EquipmentController],
  providers: [EquipmentService],
  exports: [EquipmentService],
})
export class EquipmentModule {}

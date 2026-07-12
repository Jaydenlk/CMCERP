// `equipment/` 模块核心业务逻辑 — 《接口》§3.5 全部 11 个端点。
//
// 红线核对（《任务卡》T18"禁止触碰清单"逐条对应实现位置）：
// 1. trap-6——`Equipment.status` 与 `BorrowRecord.status` 两条独立状态机，
//    分别经 `./equipment-status.util.ts` `assertEquipmentStatusTransitionLegal()`
//    与 `./borrow-record-state-machine.ts` `assertBorrowRecordStatusTransitionLegal()`
//    守卫，本文件不直接互相赋值（`Equipment.status` 在 `pickupBorrowRecord()`/
//    `returnBorrowRecord()` 联动写入时，走的是各自独立的状态机守卫，非同一次
//    赋值来源）。
// 2. 冲突检测必须在**提交申请前**触发——`createBorrowRecord()` 在写入新
//    `BorrowRecord` 之前调用 `./conflict-detector.ts` `detectBorrowConflict()`，
//    检出冲突直接拒绝（`RESOURCE_CONFLICT`），不建 `pending_approval` 记录
//    再等审批阶段才发现。
// 3. 高价值设备缺照片/签字 → `VALIDATION_FAILED`；低价值设备无需审批直接
//    `picked_up`（《接口》§3.5 行6 判据，`createBorrowRecord()` 内联实现）。
// 4. `approve`/`reject` 端点调用 T13 建成的 `ApprovalService.create()` 写入
//    `ApprovalRecord(subjectType='equipment_borrow',
//    reviewRound='sole_by_equipment_manager_or_department_head')`，不自建
//    独立审批状态机（复用 `../approval/approval.service.ts`，不复制其逻辑）。
import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { InjectRepository } from "@nestjs/typeorm";
import { isUUID } from "class-validator";
import { FindOptionsWhere, IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { EquipmentCategory } from "./entities/equipment-category.entity";
import { Equipment } from "./entities/equipment.entity";
import { BorrowRecord } from "./entities/borrow-record.entity";
import {
  assertEquipmentStatusTransitionLegal,
  IllegalEquipmentStatusTransitionError,
} from "./equipment-status.util";
import {
  assertBorrowRecordStatusTransitionLegal,
  IllegalBorrowRecordStatusTransitionError,
} from "./borrow-record-state-machine";
import { detectBorrowConflict } from "./conflict-detector";
import { FilesService } from "../files/files.service";
import { UpdateEquipmentCategoryDto } from "./dto/update-equipment-category.dto";
import { CreateEquipmentCategoryDto } from "./dto/create-equipment-category.dto";
import { CreateEquipmentDto } from "./dto/create-equipment.dto";
import { UpdateEquipmentDto } from "./dto/update-equipment.dto";
import { ListEquipmentQueryDto } from "./dto/list-equipment-query.dto";
import { CreateBorrowRecordDto } from "./dto/create-borrow-record.dto";
import { RejectBorrowRecordDto } from "./dto/reject-borrow-record.dto";
import { PickupBorrowRecordDto } from "./dto/pickup-borrow-record.dto";
import { ListBorrowRecordsQueryDto } from "./dto/list-borrow-records-query.dto";
import {
  businessRuleRejected,
  forbiddenRole,
  forbiddenVisibility,
  notFound,
  resourceConflictEquipment,
  stateTransitionIllegal,
  validationFailed,
} from "./equipment-http-error.util";
import { ApprovalService } from "../approval/approval.service";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function generateAssetNo(): string {
  return `EQ-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

@Injectable()
export class EquipmentService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(EquipmentCategory)
    private readonly categoryRepo: Repository<EquipmentCategory>,
    @InjectRepository(Equipment)
    private readonly equipmentRepo: Repository<Equipment>,
    @InjectRepository(BorrowRecord)
    private readonly borrowRecordRepo: Repository<BorrowRecord>,
    private readonly approvalService: ApprovalService,
    // C-4（docs/17 §2 波C）"四附件接线"：`conditionPhotoAttachment` 引用的
    // fileId 存在性校验，见 `createBorrowRecord()`/`pickupBorrowRecord()`。
    private readonly filesService: FilesService,
  ) {}

  // ---------------------------------------------------------------------
  // GET /equipment/categories（《接口》§3.5 行1）
  // ---------------------------------------------------------------------

  async listCategories() {
    const categories = await this.categoryRepo.find();
    return { data: categories };
  }

  // ---------------------------------------------------------------------
  // POST /equipment/categories（G8，docs/14 §4 缺口台账——《接口》§3.5 原表格
  // 未登记本端点，`update-equipment-category.dto.ts` 头部注释记录了此前"KISS
  // 不擅自新增"的决定；docs/17 任务卡 C-3 明确要求补齐，权限门照抄
  // `updateCategory()`（同一张表"分级调整"行的既有写操作角色门，不自创
  // 权限规则）。
  // ---------------------------------------------------------------------

  async createCategory(callerId: string, dto: CreateEquipmentCategoryDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    // 名称唯一（实体列 `unique: true`，此处提前查库给出用户可读文案，同
    // 《接口》§3.5 `POST /equipment` 行"编号重复 → VALIDATION_FAILED"同一
    // 错误码约定，不等到 DB 唯一约束报错才处理）。
    const existing = await this.categoryRepo.findOneBy({ name: dto.name });
    if (existing) {
      throw validationFailed("这个设备类别名称已经存在了，换一个名字试试");
    }

    const category = this.categoryRepo.create({
      name: dto.name,
      tier: dto.tier,
    });
    const saved = await this.categoryRepo.save(category);
    return { category: saved };
  }

  // ---------------------------------------------------------------------
  // PATCH /equipment/categories/:id（《接口》§3.5 行2）
  // ---------------------------------------------------------------------

  async updateCategory(callerId: string, id: string, dto: UpdateEquipmentCategoryDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    const category = await this.categoryRepo.findOneBy({ id });
    if (!category) throw notFound();

    category.tier = dto.tier;
    const saved = await this.categoryRepo.save(category);
    return { category: saved };
  }

  // ---------------------------------------------------------------------
  // GET /equipment（《接口》§3.5 行3）
  // ---------------------------------------------------------------------

  async listEquipment(query: ListEquipmentQueryDto) {
    const all = await this.equipmentRepo.find({
      where: {
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
    });
    const page = query.page ?? 1;
    const pageSize = query.pageSize ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const start = (page - 1) * pageSize;
    const pageItems = all.slice(start, start + pageSize);
    return { data: pageItems, meta: { page, pageSize, total: all.length } };
  }

  // ---------------------------------------------------------------------
  // POST /equipment（《接口》§3.5 行4）
  // ---------------------------------------------------------------------

  async createEquipment(callerId: string, dto: CreateEquipmentDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    const category = await this.categoryRepo.findOneBy({ id: dto.categoryId });
    if (!category) throw notFound("没找到这个设备类别，检查一下是不是选错了");

    const equipment = this.equipmentRepo.create({
      assetNo: generateAssetNo(),
      categoryId: dto.categoryId,
      name: dto.name,
      status: "available",
      location: dto.location ?? null,
      responsibleMemberId: dto.responsibleMemberId ?? null,
    });
    const saved = await this.equipmentRepo.save(equipment);
    return { equipment: saved };
  }

  // ---------------------------------------------------------------------
  // PATCH /equipment/:id（《接口》§3.5 行5）
  // ---------------------------------------------------------------------

  async updateEquipment(callerId: string, id: string, dto: UpdateEquipmentDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    const equipment = await this.equipmentRepo.findOneBy({ id });
    if (!equipment) throw notFound();

    if (dto.status && dto.status !== equipment.status) {
      try {
        assertEquipmentStatusTransitionLegal(equipment.status, dto.status);
      } catch (err) {
        if (err instanceof IllegalEquipmentStatusTransitionError) {
          throw stateTransitionIllegal("这个设备现在的状态不能这样改，刷新看看最新情况再操作");
        }
        throw err;
      }
      equipment.status = dto.status;
    }
    if (dto.name !== undefined) equipment.name = dto.name;
    if (dto.location !== undefined) equipment.location = dto.location;
    if (dto.responsibleMemberId !== undefined) {
      equipment.responsibleMemberId = dto.responsibleMemberId;
    }

    const saved = await this.equipmentRepo.save(equipment);
    return { equipment: saved };
  }

  // ---------------------------------------------------------------------
  // POST /equipment/borrow-records（《接口》§3.5 行6）
  // ---------------------------------------------------------------------

  async createBorrowRecord(callerId: string, dto: CreateBorrowRecordDto) {
    const equipment = await this.equipmentRepo.findOneBy({ id: dto.equipmentId });
    if (!equipment) throw notFound("没找到这个设备，检查一下是不是选错了");
    const category = await this.categoryRepo.findOneBy({ id: equipment.categoryId });
    if (!category) throw notFound("没找到这个设备的类别配置");

    const requestedStartAt = new Date(dto.requestedStartAt);
    const requestedEndAt = new Date(dto.requestedEndAt);
    if (requestedEndAt.getTime() <= requestedStartAt.getTime()) {
      throw validationFailed("结束时间要比开始时间晚，检查一下再提交");
    }

    const isHighValue = category.tier === "high_value";
    if (isHighValue) {
      if (!dto.conditionPhotoAttachment?.length || !dto.signatureAttachment?.length) {
        throw validationFailed("这是高价值设备，领用前要上传现状照片和签字");
      }
    }

    // C-4（docs/17 §2 波C）"四附件接线"：`conditionPhotoAttachment` 数组元素
    // 如今是 `POST /files` 返回的 fileId（本地上传引用），逐个校验存在性——
    // 不存在的 fileId（如伪造/拼错）一律拒绝，不静默接受悬空引用。
    for (const fileId of dto.conditionPhotoAttachment ?? []) {
      await this.filesService.assertFileExists(fileId);
    }

    // 红线：冲突检测必须在提交申请前触发（《架构》§5 危险区不变量）。
    const existing = await this.borrowRecordRepo.find({
      where: { equipmentId: dto.equipmentId },
    });
    const conflictResult = detectBorrowConflict(existing, {
      equipmentId: dto.equipmentId,
      requestedStartAt,
      requestedEndAt,
    });
    if (conflictResult.hasConflict) {
      throw resourceConflictEquipment("这个时间段这个设备已经被别人借走了，试试换个时间？");
    }

    const record = this.borrowRecordRepo.create({
      equipmentId: dto.equipmentId,
      borrowerMemberId: callerId,
      relatedTaskId: dto.relatedTaskId ?? null,
      requestedStartAt,
      requestedEndAt,
      approvedByMemberId: null,
      conditionPhotoAttachment: dto.conditionPhotoAttachment ?? null,
      signatureAttachment: dto.signatureAttachment ?? null,
      // 分级简化流程（《数据模型》§7.3 判据）：低价值直接 picked_up 免审批，
      // 高价值需先过 pending_approval。
      status: isHighValue ? "pending_approval" : "picked_up",
      pickedUpAt: isHighValue ? null : new Date(),
      returnedAt: null,
      overdueReminderSentAt: null,
    });
    const saved = await this.borrowRecordRepo.save(record);

    // C-4 返修（AUDIT-C4 FAIL 根因）：`assertFileExists()` 只校验存在性，
    // 从不写 `uploaded_files.entityType`/`entityId`——导致 R9
    // "对该 borrow_record 有权限的成员可下载" 这条授权分支在生产环境
    // 永远拿不到匹配行、恒 403。这里在拿到 `saved.id` 后紧邻绑定，只对
    // UUID 形态的值绑（飞书 `attachment://` 等非本地上传引用不绑，同
    // `timetable.service.ts` `createSubmission()` 既有写法，保 T30 兼容）。
    for (const fileId of dto.conditionPhotoAttachment ?? []) {
      if (isUUID(fileId)) {
        await this.filesService.bindToEntity(fileId, "borrow_record", saved.id);
      }
    }

    if (!isHighValue) {
      // 低价值一键借还：设备状态联动 borrowed（各自独立状态机守卫，见文件头注释第1条）。
      await this.applyEquipmentStatusTransition(equipment, "borrowed");
    }

    return { borrowRecord: saved };
  }

  // ---------------------------------------------------------------------
  // POST /equipment/borrow-records/:id/approve（《接口》§3.5 行7）
  // ---------------------------------------------------------------------

  async approveBorrowRecord(callerId: string, id: string) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    const record = await this.borrowRecordRepo.findOneBy({ id });
    if (!record) throw notFound();
    const equipment = await this.equipmentRepo.findOneBy({ id: record.equipmentId });
    if (!equipment) throw notFound("没找到这个设备，可能已经被删掉了");
    const category = await this.categoryRepo.findOneBy({ id: equipment.categoryId });

    if (category?.tier !== "high_value") {
      throw businessRuleRejected("这个设备是一键借还的，不需要审批");
    }

    try {
      assertBorrowRecordStatusTransitionLegal(record.status, "approved");
    } catch (err) {
      if (err instanceof IllegalBorrowRecordStatusTransitionError) {
        throw stateTransitionIllegal("这条借用申请现在的状态不能这样改，刷新看看最新情况再操作");
      }
      throw err;
    }

    record.status = "approved";
    record.approvedByMemberId = callerId;
    const saved = await this.borrowRecordRepo.save(record);

    await this.approvalService.create({
      subjectType: "equipment_borrow",
      subjectId: record.id,
      reviewRound: "sole_by_equipment_manager_or_department_head",
      approverMemberId: callerId,
      decision: "approved",
    });

    return { borrowRecord: saved };
  }

  // ---------------------------------------------------------------------
  // POST /equipment/borrow-records/:id/reject（《接口》§3.5 行8）
  // ---------------------------------------------------------------------

  async rejectBorrowRecord(callerId: string, id: string, dto: RejectBorrowRecordDto) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    const record = await this.borrowRecordRepo.findOneBy({ id });
    if (!record) throw notFound();

    try {
      assertBorrowRecordStatusTransitionLegal(record.status, "rejected");
    } catch (err) {
      if (err instanceof IllegalBorrowRecordStatusTransitionError) {
        throw stateTransitionIllegal("这条借用申请现在的状态不能这样改，刷新看看最新情况再操作");
      }
      throw err;
    }

    record.status = "rejected";
    record.approvedByMemberId = callerId;
    const saved = await this.borrowRecordRepo.save(record);

    await this.approvalService.create({
      subjectType: "equipment_borrow",
      subjectId: record.id,
      reviewRound: "sole_by_equipment_manager_or_department_head",
      approverMemberId: callerId,
      decision: "rejected",
      comment: dto.reason,
    });

    return { borrowRecord: saved };
  }

  // ---------------------------------------------------------------------
  // POST /equipment/borrow-records/:id/pickup（《接口》§3.5 行9）
  // ---------------------------------------------------------------------

  async pickupBorrowRecord(callerId: string, id: string, dto: PickupBorrowRecordDto) {
    const record = await this.borrowRecordRepo.findOneBy({ id });
    if (!record) throw notFound();
    if (record.borrowerMemberId !== callerId) {
      throw forbiddenVisibility("这条不是你能领用的记录");
    }
    const equipment = await this.equipmentRepo.findOneBy({ id: record.equipmentId });
    if (!equipment) throw notFound("没找到这个设备，可能已经被删掉了");
    const category = await this.categoryRepo.findOneBy({ id: equipment.categoryId });

    // 状态机守卫先于业务字段校验——"未经审批直接领用"是比"缺照片/签字"更
    // 根本的拒绝理由（《接口》§3.5 行9 明确标注该场景为 409，而非 400），
    // 顺序颠倒会让本该 409 的场景被更早触发的 400 掩盖。
    try {
      assertBorrowRecordStatusTransitionLegal(record.status, "picked_up");
    } catch (err) {
      if (err instanceof IllegalBorrowRecordStatusTransitionError) {
        throw resourceConflictEquipment("这条借用申请还没审批完，不能直接领用");
      }
      throw err;
    }

    if (category?.tier === "high_value") {
      const photo = dto.conditionPhotoAttachment ?? record.conditionPhotoAttachment;
      const signature = dto.signatureAttachment ?? record.signatureAttachment;
      if (!photo?.length || !signature?.length) {
        throw validationFailed("这是高价值设备，领用前要上传现状照片和签字");
      }
    }

    // C-4（docs/17 §2 波C）"四附件接线"：同 `createBorrowRecord()`，本次提交
    // 的 fileId 逐个校验存在性。
    for (const fileId of dto.conditionPhotoAttachment ?? []) {
      await this.filesService.assertFileExists(fileId);
    }

    record.status = "picked_up";
    record.pickedUpAt = new Date();
    if (dto.conditionPhotoAttachment) record.conditionPhotoAttachment = dto.conditionPhotoAttachment;
    if (dto.signatureAttachment) record.signatureAttachment = dto.signatureAttachment;
    const saved = await this.borrowRecordRepo.save(record);

    // C-4 返修：同 `createBorrowRecord()`，本次提交带的 fileId 紧邻绑定
    // 到本条 `borrow_record`（领用阶段补传影像的场景，同样需要绑定，
    // 否则该场景下上传的照片同样是 R9 死链接）。
    for (const fileId of dto.conditionPhotoAttachment ?? []) {
      if (isUUID(fileId)) {
        await this.filesService.bindToEntity(fileId, "borrow_record", saved.id);
      }
    }

    await this.applyEquipmentStatusTransition(equipment, "borrowed");

    return { borrowRecord: saved };
  }

  // ---------------------------------------------------------------------
  // POST /equipment/borrow-records/:id/return（《接口》§3.5 行10）
  // ---------------------------------------------------------------------

  async returnBorrowRecord(callerId: string, id: string) {
    const caller = await this.getCallerContext(callerId);
    const record = await this.borrowRecordRepo.findOneBy({ id });
    if (!record) throw notFound();
    const isOwnerOrManager =
      record.borrowerMemberId === callerId || this.isDHOrEquipmentManager(caller.roleCodes);
    if (!isOwnerOrManager) {
      throw forbiddenVisibility("这条不是你能操作的借还记录");
    }

    const equipment = await this.equipmentRepo.findOneBy({ id: record.equipmentId });
    if (!equipment) throw notFound("没找到这个设备，可能已经被删掉了");

    try {
      assertBorrowRecordStatusTransitionLegal(record.status, "returned");
    } catch (err) {
      if (err instanceof IllegalBorrowRecordStatusTransitionError) {
        throw stateTransitionIllegal("这条借用记录现在的状态不能这样改，刷新看看最新情况再操作");
      }
      throw err;
    }

    record.status = "returned";
    record.returnedAt = new Date();
    const saved = await this.borrowRecordRepo.save(record);

    await this.applyEquipmentStatusTransition(equipment, "available");

    return { borrowRecord: saved };
  }

  // ---------------------------------------------------------------------
  // GET /equipment/borrow-records（《接口》§3.5 行11）
  // ---------------------------------------------------------------------

  async listBorrowRecords(callerId: string, query: ListBorrowRecordsQueryDto) {
    const caller = await this.getCallerContext(callerId);
    const isManager = this.isDHOrEquipmentManager(caller.roleCodes);

    if (!isManager && query.borrowerId && query.borrowerId !== callerId) {
      throw forbiddenVisibility("这条不是你能看的借还记录");
    }

    const where: FindOptionsWhere<BorrowRecord> = {};
    if (query.equipmentId) where.equipmentId = query.equipmentId;
    if (query.status) where.status = query.status;
    if (isManager) {
      if (query.borrowerId) where.borrowerMemberId = query.borrowerId;
    } else {
      where.borrowerMemberId = callerId;
    }

    const records = await this.borrowRecordRepo.find({ where });
    return { data: records };
  }

  // ---------------------------------------------------------------------
  // GET /equipment/approvals（G10，docs/14 §4 缺口台账）——借还审批队列聚合
  // 视图，供 `admin-console/src/app/api/equipment/approvals/route.ts` 消费
  // （该 route.ts 头部注释已记录：真实端点当时只支持单一 subjectId 查询，
  // 前端自行拼 3 次调用+内存 join；其中 `GET /equipment?pageSize=100` 受
  // `MAX_PAGE_SIZE=100` 硬顶，设备总数超过 100 时 join 会漏掉超出部分对应
  // 的 equipment/category 详情——已知缺口，本次登记为 G10）。
  //
  // 修法：本方法不改 `listEquipment()` 对外的分页契约（`MAX_PAGE_SIZE=100`
  // 是仓库级约定，`task/`/`org/`/`knowledge/`/`notification/`/`project/`/
  // `recruitment/`/`privacy/` 等 8 个模块共用同一常量，单独放宽某个端点的
  // 单页上限会制造契约不一致——不改语义，机械修复）。真正的漏拉根因是
  // "HTTP 往返在单页截断"，不是"仓储查询本身有硬顶"——`listEquipment()`
  // 内部其实用 `equipmentRepo.find({...})` 已一次性取出全表（分页只发生在
  // 内存 slice、服务返回给 HTTP 层那一步），聚合场景不需要经过那次 HTTP
  // 形状截断，直接在服务内部对同一份仓储数据做全量查询+内存 join，天然不
  // 漏（等价于"内部翻页直到取完"，但因为底层查询本就不分页，聚合直接一次
  // 拿全量即是该循环收敛后的结果，避免为已经全量的数据重复发多次往返）。
  // ---------------------------------------------------------------------

  async listApprovalsAggregate(callerId: string) {
    const caller = await this.getCallerContext(callerId);
    this.assertDHOrEquipmentManager(caller.roleCodes);

    const records = await this.borrowRecordRepo.find({ where: { status: "pending_approval" } });
    const equipmentList = await this.equipmentRepo.find({});
    const categories = await this.categoryRepo.find();

    const equipmentById = new Map(equipmentList.map((e) => [e.id, e]));
    const categoryById = new Map(categories.map((c) => [c.id, c]));

    const data = records.map((record) => {
      const equipment = equipmentById.get(record.equipmentId) ?? null;
      const category = equipment ? categoryById.get(equipment.categoryId) ?? null : null;
      return { record, equipment, category };
    });

    return { data };
  }

  // ---------------------------------------------------------------------
  // 私有辅助方法
  // ---------------------------------------------------------------------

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

  private isDHOrEquipmentManager(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC") || roleCodes.includes("+EM");
  }

  private assertDHOrEquipmentManager(roleCodes: RoleCode[]): void {
    if (!this.isDHOrEquipmentManager(roleCodes)) {
      throw forbiddenRole();
    }
  }

  /** `Equipment.status` 联动迁移的唯一入口——借还生命周期驱动的迁移，经状态机守卫但不对外暴露为用户直接可选的 PATCH 分支（trap-6：与用户发起的 `updateEquipment()` 迁移分开处理，见文件头注释）。 */
  private async applyEquipmentStatusTransition(
    equipment: Equipment,
    to: Equipment["status"],
  ): Promise<void> {
    if (equipment.status === to) return;
    assertEquipmentStatusTransitionLegal(equipment.status, to);
    equipment.status = to;
    await this.equipmentRepo.save(equipment);
  }
}

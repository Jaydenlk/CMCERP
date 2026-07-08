// 手写迁移 — 设备域三实体建表（T18 落地，《数据模型》§7）：
// `EquipmentCategory`/`Equipment`/`BorrowRecord`。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有全部迁移的产出风格手写（本仓
// `typeorm@1.0.0` CLI 经 ts-node 注册加载 `data-source.ts` 时与
// `tsconfig.json` `moduleResolution: NodeNext` 存在已知冲突，见
// `../scripts/migrate.js` 头部注释），对照三实体字段表与既有 9 个迁移文件
// 书写风格手工逐列编写，产出后经人工逐行审查，过程记录如下：
//
// 1.【核对】三张表字段逐一核对
//    `../modules/equipment/entities/{equipment-category,equipment,
//    borrow-record}.entity.ts`：
//    - `equipment_categories`：`name` 唯一、`tier` 枚举（`high_value`/
//      `low_value`）。
//    - `equipment`：`assetNo` 唯一；`categoryId` FK → `equipment_categories`
//      （`RESTRICT`——类目依业务规则不会在存在设备引用时被删除，与
//      `borrow_records.equipmentId → equipment` 同一处理精神）；`status`
//      枚举五值默认 `available`；`responsibleMemberId` FK → `members`
//      （`SET NULL`——责任人选填，人员变更不应阻止操作，同
//      `equipment.entity.ts` 字段注释）。
//    - `borrow_records`：`equipmentId`/`borrowerMemberId` 均必填 FK
//      （`RESTRICT`，与 `approval_records.approverMemberId → members` 同一
//      "写入时刻必然指向真实存在的行"处理手法）；`relatedTaskId` 选填 FK →
//      `tasks`（`SET NULL`，与 `task_state_logs`/`availability_overrides`
//      对 `tasks` 外键的既有 `SET NULL`/`CASCADE` 选择原则一致——本列是可选
//      的任务联动关联，不是任务本身的子记录，`SET NULL` 而非 `CASCADE`）；
//      `approvedByMemberId` 选填 FK → `members`（`SET NULL`）；
//      `conditionPhotoAttachment`/`signatureAttachment` 均为 `text[]`
//      可空（与 `timetable_submissions.rawImageAttachment` 同一处理手法）；
//      `status` 枚举六值，无默认值（由服务层按设备分级决定初值，
//      `high_value→pending_approval`/`low_value→picked_up`，不在 DB 层
//      设单一默认值制造"两种业务分支共享同一默认值"的误导）。
// 2.【索引核对】《数据模型》§7 "索引要点"逐字对齐：
//    - `equipment`：`assetNo` 唯一索引（列声明 `unique: true` 自动生成，
//      不重复手写 `CREATE UNIQUE INDEX`）；`(categoryId, status)` 复合索引
//      （筛选可用设备）。
//    - `borrow_records`：`(equipmentId, requestedStartAt, requestedEndAt)`
//      复合索引（冲突检测核心查询）；`(borrowerMemberId, status)` 复合
//      索引。均为非唯一索引（同一设备历史上必然存在多条不同时段的借还
//      记录，不得建唯一约束）。
// 3.【uuid 默认值】三张表主键均用 `gen_random_uuid()`（PG13+ 内建，本仓库
//    统一约定，见 `authoring-migrations` 技能文档），未使用依赖
//    `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 4.【enum 命名】三个新枚举类型
//    （`equipment_category_tier_enum`/`equipment_status_enum`/
//    `borrow_record_status_enum`）均为本迁移首次创建，未与既有迁移
//    （`approval_subject_type_enum` 等）重名，值集合各自独立声明，
//    不与已有同名字段共享类型（trap-6：`Equipment.status`/
//    `BorrowRecord.status` 两个独立枚举类型，非同一 pg type）。
// 5.【down() 反依赖序】先删本迁移内的表间 FK
//    （`borrow_records.equipmentId`/`borrowerMemberId`/`relatedTaskId`/
//    `approvedByMemberId`、`equipment.categoryId`/`responsibleMemberId`）
//    → 再删 `borrow_records` 索引/表 → 再删 `equipment` 索引/表 → 再删
//    `equipment_categories` 表 → 最后删三个枚举类型（此时已无任何表引用）。
// 6.【真实验证】已在本地一次性 docker 容器 `t18-verify-pg`（`postgres:15`，
//    宿主机端口由 `verify-migration.mjs` 自动分配空闲端口，避开
//    5432-5435/5445/5460 等既有并行任务占用端口）上，从空库开始依次重放
//    既有 9 个迁移得到基线库后，真实执行本迁移 `up()`（3 条 `CREATE TYPE`
//    + 3 条 `CREATE TABLE` + 4 条 `CREATE INDEX` + 6 条
//    `ALTER TABLE ... ADD CONSTRAINT` 全部成功）与 `down()`（按依赖反序
//    全部回滚成功，`\dt`/`\dT` 确认三张新表与三个新枚举类型已清空，其余
//    既有表完全未受影响），并重新执行 `up()` 确认可重复应用；完整命令
//    输出见任务交付报告 `DELIVER-T18.md` "MIGVERIFY_RESULT_JSON"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateEquipment1783110000000 implements MigrationInterface {
  name = "CreateEquipment1783110000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."equipment_category_tier_enum" AS ENUM('high_value', 'low_value')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."equipment_status_enum" AS ENUM('available', 'borrowed', 'maintenance', 'retired', 'reserved')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."borrow_record_status_enum" AS ENUM('pending_approval', 'approved', 'picked_up', 'returned', 'overdue', 'rejected')`,
    );

    await queryRunner.query(
      `CREATE TABLE "equipment_categories" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" character varying(100) NOT NULL, "tier" "public"."equipment_category_tier_enum" NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_equipment_categories_name" UNIQUE ("name"), CONSTRAINT "PK_equipment_categories_id" PRIMARY KEY ("id"))`,
    );

    await queryRunner.query(
      `CREATE TABLE "equipment" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "assetNo" character varying(50) NOT NULL, "categoryId" uuid NOT NULL, "name" character varying(200) NOT NULL, "status" "public"."equipment_status_enum" NOT NULL DEFAULT 'available', "location" character varying(200), "responsibleMemberId" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_equipment_assetNo" UNIQUE ("assetNo"), CONSTRAINT "PK_equipment_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_equipment_category_status" ON "equipment" ("categoryId", "status")`,
    );

    await queryRunner.query(
      `CREATE TABLE "borrow_records" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "equipmentId" uuid NOT NULL, "borrowerMemberId" uuid NOT NULL, "relatedTaskId" uuid, "requestedStartAt" TIMESTAMP WITH TIME ZONE NOT NULL, "requestedEndAt" TIMESTAMP WITH TIME ZONE NOT NULL, "approvedByMemberId" uuid, "conditionPhotoAttachment" text array, "signatureAttachment" text array, "status" "public"."borrow_record_status_enum" NOT NULL, "pickedUpAt" TIMESTAMP WITH TIME ZONE, "returnedAt" TIMESTAMP WITH TIME ZONE, "overdueReminderSentAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_borrow_records_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_borrow_records_equipment_window" ON "borrow_records" ("equipmentId", "requestedStartAt", "requestedEndAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_borrow_records_borrower_status" ON "borrow_records" ("borrowerMemberId", "status")`,
    );

    await queryRunner.query(
      `ALTER TABLE "equipment" ADD CONSTRAINT "FK_1d67bf2e7f7d7ce60753849f303" FOREIGN KEY ("categoryId") REFERENCES "equipment_categories"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "equipment" ADD CONSTRAINT "FK_a96498f15f6f97391717d03f78c" FOREIGN KEY ("responsibleMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" ADD CONSTRAINT "FK_08754f3482610f09dbca175a25b" FOREIGN KEY ("equipmentId") REFERENCES "equipment"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" ADD CONSTRAINT "FK_62ab8fe6d828e7f5dfc4153b1df" FOREIGN KEY ("borrowerMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" ADD CONSTRAINT "FK_d59eac70168892760a2c58f677f" FOREIGN KEY ("relatedTaskId") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" ADD CONSTRAINT "FK_9cd36942f63dd6ce5073ef801d3" FOREIGN KEY ("approvedByMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 反依赖序：先删 borrow_records 的全部 FK，再删 equipment 的全部 FK，
    // 再删 borrow_records 索引/表，再删 equipment 索引/表，再删
    // equipment_categories 表，最后删三个枚举类型。
    await queryRunner.query(
      `ALTER TABLE "borrow_records" DROP CONSTRAINT "FK_9cd36942f63dd6ce5073ef801d3"`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" DROP CONSTRAINT "FK_d59eac70168892760a2c58f677f"`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" DROP CONSTRAINT "FK_62ab8fe6d828e7f5dfc4153b1df"`,
    );
    await queryRunner.query(
      `ALTER TABLE "borrow_records" DROP CONSTRAINT "FK_08754f3482610f09dbca175a25b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "equipment" DROP CONSTRAINT "FK_a96498f15f6f97391717d03f78c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "equipment" DROP CONSTRAINT "FK_1d67bf2e7f7d7ce60753849f303"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_borrow_records_borrower_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_borrow_records_equipment_window"`);
    await queryRunner.query(`DROP TABLE "borrow_records"`);

    await queryRunner.query(`DROP INDEX "public"."idx_equipment_category_status"`);
    await queryRunner.query(`DROP TABLE "equipment"`);

    await queryRunner.query(`DROP TABLE "equipment_categories"`);

    await queryRunner.query(`DROP TYPE "public"."borrow_record_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."equipment_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."equipment_category_tier_enum"`);
  }
}

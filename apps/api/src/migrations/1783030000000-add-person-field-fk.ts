// 手写/精简迁移 — 补 `RoleAssignment.assignedByMemberId`、
// `TimetableSubmission.submittedByMemberId`/`confirmedByMemberId` 三个
// PERSON 字段的外键约束（T02 审计遗留 minor，org 域归 T05 负责，见任务卡
// "转办必办"第①条）。
//
// 背景：T02 落地 `RoleAssignment`/`TimetableSubmission` 时，`assignedByMemberId`/
// `submittedByMemberId`/`confirmedByMemberId` 三个"操作人"字段刻意只落裸
// `uuid` 列、不建外键（对齐当时 `AuditLog.actorMemberId`/`targetMemberId`
// 的处理先例：审计/操作留痕字段与"被引用对象删除时是否级联"是两个独立
// 决策）。T02 审计复核认为：这三个字段虽是"谁做的"这一溯源信息，但
// `Member` 依业务规则永不硬删除（只走 `status='departed'` 软状态机，见
// 《数据模型》§2.1.1），因此现实中 `ON DELETE` 触发条件极少出现；即便如此，
// 为保证引用完整性且不让"操作人离队"（未来若产品侧允许硬删除历史成员数据，
// 或测试/运维场景下的真实 DELETE）连坐删除本条业务记录本身，仍应显式声明
// `ON DELETE SET NULL`（而非 `CASCADE`/`RESTRICT`）：角色任命记录、课表提交
// 记录的业务事实（"谁在什么时间被任命/提交了什么"）不因操作人这一条外部
// 引用被清空而失去存在意义，与 `AuditLog.actorMemberId` 保持裸列不建强 FK
// 的原因不同（那里是"系统占位 actor 不一定实际存在于 members 表"，此处
// 三个字段在写入时刻必然指向真实存在的 `Member`，属于可以放心建 FK 的场景）。
//
// 《行为纪律》§7第3条要求：本文件由 `typeorm migration:generate`（对照
// 本地一次性 postgres:15 容器 `t05-verify-pg`，先重放既有三个迁移
// `1783017021716-create-org-timetable`/`1783020000000-create-task`/
// `1783025211867-create-invite-code` 得到"迁移前基线"，再对照本任务修改后
// 的 `RoleAssignment`/`TimetableSubmission` 实体生成 diff）自动生成初稿后，
// 经人工逐行审查，过程记录如下（完整记录另见任务交付报告"迁移审查记录"
// 一节）：
//
// 1.【核对，未改动】自动生成产物仅含 5 条语句（2 条 `ALTER COLUMN ... DROP
//    NOT NULL` + 3 条 `ADD CONSTRAINT ... FOREIGN KEY ... ON DELETE SET
//    NULL`），未额外产出无关 DDL（证明本次仅有的实体改动——两个字段类型由
//    `string` 收紧为 `string | null` 并各补一个 `@ManyToOne` 关系——与
//    diff 范围精确对应，无 schema drift）。`confirmedByMemberId` 此前已是
//    `nullable: true`，故本次未再对它执行 `DROP NOT NULL`，只补 FK，与
//    diff 输出一致。
// 2.【核对，未改动】FK 约束名沿用 TypeORM 生成器默认的哈希命名规则
//    （`FK_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`），与 T02/T03/T11 三个既有
//    迁移文件的命名风格保持一致，未人工替换为语义化名称（保持仓库内 FK
//    命名风格统一，避免后续迁移 diff 因命名规则不一致而产生误报）。
// 3.【核对，未改动】未额外引入 CHECK 约束或索引调整——三个字段此前均无
//    独立索引声明，本次不新增。
// 4.【真实验证】已在本地一次性 postgres:15 容器（`t05-verify-pg`，端口
//    5433，用法同 T03 先例）上，从空库开始依次重放三个既有迁移后，真实
//    执行本迁移 `up()`（2 条 `ALTER COLUMN`/3 条 `ADD CONSTRAINT` 全部成功）
//    与 `down()`（5 条语句按依赖反序全部回滚成功，`\d role_assignments`/
//    `\d timetable_submissions` 确认约束已清除、列 NOT NULL 已恢复），
//    非仅静态审阅；验证记录见任务交付报告"迁移审查记录"一节，验证完毕后
//    已清理该一次性容器。
import { MigrationInterface, QueryRunner } from "typeorm";

export class AddPersonFieldFk1783030000000 implements MigrationInterface {
  name = "AddPersonFieldFk1783030000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "role_assignments" ALTER COLUMN "assignedByMemberId" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" ALTER COLUMN "submittedByMemberId" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "role_assignments" ADD CONSTRAINT "FK_8db5091cfd3495a5830385b1069" FOREIGN KEY ("assignedByMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" ADD CONSTRAINT "FK_b81985520020ec8f3c0b3508621" FOREIGN KEY ("submittedByMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" ADD CONSTRAINT "FK_15c1fd718b1950a5454d1e5dcc5" FOREIGN KEY ("confirmedByMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" DROP CONSTRAINT "FK_15c1fd718b1950a5454d1e5dcc5"`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" DROP CONSTRAINT "FK_b81985520020ec8f3c0b3508621"`,
    );
    await queryRunner.query(
      `ALTER TABLE "role_assignments" DROP CONSTRAINT "FK_8db5091cfd3495a5830385b1069"`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" ALTER COLUMN "submittedByMemberId" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "role_assignments" ALTER COLUMN "assignedByMemberId" SET NOT NULL`,
    );
  }
}

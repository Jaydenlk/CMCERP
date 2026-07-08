// `schedule/` 模块装配 — 与 `equipment/`/`task/` 同样的接入约定：本模块
// **主动**接入 `apps/api/src/app.module.ts`（leader 派工要求本卡自证真实
// DI 装配无报错，《任务卡》T26 goal 第3条，同 T18 先例）。
//
// 命名注意：导出类刻意命名为 `ScheduleDomainModule` 而非字面 `ScheduleModule`
// ——`@nestjs/schedule` 包本身导出一个同名 `ScheduleModule`（`app.module.ts`
// 已 import 用于 `ScheduleModule.forRoot()` 支撑 `RetentionCleanupCron` 的
// `@Cron` 装饰器），两者若同名会在 `app.module.ts` 产生 `TS2300: Duplicate
// identifier` 编译错误（本任务 tsc 实测复现过一次，改名后消除，不使用
// import 别名掩盖，直接从源头避免同名）。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { DutyRosterEntry } from "./entities/duty-roster-entry.entity";
import { ScheduleController } from "./schedule.controller";
import { ScheduleService } from "./schedule.service";
import { FeishuCalendarService } from "./feishu-calendar.service";
import { FEISHU_CALENDAR_CLIENT } from "./schedule.constants";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      TimetableSlot,
      TimetableSubmission,
      AvailabilityOverride,
      BorrowRecord,
      DutyRosterEntry,
    ]),
  ],
  controllers: [ScheduleController],
  providers: [
    ScheduleService,
    { provide: FEISHU_CALENDAR_CLIENT, useClass: FeishuCalendarService },
  ],
  exports: [ScheduleService],
})
export class ScheduleDomainModule {}

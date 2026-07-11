// `files/` 模块装配 — 与 `equipment/`（T18）同样的接入约定：本模块主动接入
// `apps/api/src/app.module.ts`（leader 派工要求本卡自证真实 DI 装配，同
// T18/T25/T26/T39 先例，见 `app.module.ts` 头部注释）。
import { Module } from "@nestjs/common";
import { MulterModule } from "@nestjs/platform-express";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { UploadedFile } from "./entities/uploaded-file.entity";
import { FilesController } from "./files.controller";
import { FilesService } from "./files.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Member,
      RoleAssignment,
      UploadedFile,
      BorrowRecord,
      TimetableSubmission,
    ]),
    // multer 内存存储——不传 `storage`/`dest` 时 multer 默认用
    // `memoryStorage()`（见 `multer/index.js` `Multer()` 构造函数），文件先
    // 整体读入 `Buffer`（供魔数校验），校验通过后服务层再手动落盘
    // （`files.service.ts` `saveToDisk()`），不用 multer 自带的
    // `diskStorage`（那样会在魔数校验之前就已经写盘，无法在写盘前拦截
    // 伪装文件）。
    MulterModule.register({}),
  ],
  controllers: [FilesController],
  providers: [FilesService],
  exports: [FilesService],
})
export class FilesModule {}

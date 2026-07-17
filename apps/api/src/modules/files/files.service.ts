// `files/` 模块核心业务逻辑 —《任务卡》C-4：本地磁盘上传/元数据/鉴权下载。
//
// 红线核对：
// 1. 不走 OSS/S3，本地磁盘目录（`UPLOAD_DIR`），签字能力砍除（不做签字采集
//    端点/字段）。
// 2. `objectKey` 用随机 uuid 做磁盘文件名，不含原始文件名/个人信息（见
//    `saveToDisk()`）。
// 3. 上传校验三重：大小上限（`UPLOAD_MAX_BYTES`）→ MIME 白名单 → 魔数校验
//    （`file-signature.util.ts`，防伪装扩展名/伪装 Content-Type）。
// 4. 下载 R9：只有上传者本人、或对关联业务实体有可见权限的成员能下载；
//    过滤在服务层（查询层），不在 controller/前端裁剪（《数据模型》§16）。
import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { unauthenticated } from "../auth/http-error.util";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { UploadedFile, UploadedFileEntityType } from "./entities/uploaded-file.entity";
import { resolveMaxUploadBytes, resolveUploadDir } from "./files.constants";
import {
  ALLOWED_MIME_TYPES,
  isAllowedMimeType,
  matchesDeclaredMimeType,
} from "./file-signature.util";
import { fileRejected, forbiddenVisibility, notFound } from "./files-http-error.util";

export interface IncomingUploadFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface DownloadResult {
  file: UploadedFile;
  content: Buffer;
}

@Injectable()
export class FilesService {
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(UploadedFile)
    private readonly uploadedFileRepo: Repository<UploadedFile>,
    @InjectRepository(BorrowRecord)
    private readonly borrowRecordRepo: Repository<BorrowRecord>,
    @InjectRepository(TimetableSubmission)
    private readonly timetableSubmissionRepo: Repository<TimetableSubmission>,
  ) {}

  // ---------------------------------------------------------------------
  // POST /files
  // ---------------------------------------------------------------------

  async uploadFile(callerId: string, incoming: IncomingUploadFile | undefined) {
    const caller = await this.getCallerContext(callerId);

    if (!incoming) {
      throw fileRejected("没有收到文件，选一个再上传");
    }

    const maxBytes = resolveMaxUploadBytes();
    if (incoming.size > maxBytes) {
      throw fileRejected(
        `文件太大了，最大支持 ${Math.floor(maxBytes / (1024 * 1024))}MB`,
      );
    }

    if (!isAllowedMimeType(incoming.mimetype)) {
      throw fileRejected(
        `不支持这种文件类型，只能上传 ${ALLOWED_MIME_TYPES.join("/")}`,
      );
    }

    if (!matchesDeclaredMimeType(incoming.buffer, incoming.mimetype)) {
      throw fileRejected("这个文件的实际内容跟扩展名对不上，换一个真实文件试试");
    }

    const id = randomUUID();
    await this.saveToDisk(id, incoming.buffer);

    const record = this.uploadedFileRepo.create({
      id,
      objectKey: id,
      originalName: incoming.originalname,
      mimeType: incoming.mimetype,
      sizeBytes: incoming.size,
      uploaderMemberId: caller.member.id,
      entityType: null,
      entityId: null,
    });
    const saved = await this.uploadedFileRepo.save(record);

    return {
      fileId: saved.id,
      downloadUrl: `/api/v1/files/${saved.id}`,
    };
  }

  // ---------------------------------------------------------------------
  // GET /files/:id
  // ---------------------------------------------------------------------

  async downloadFile(callerId: string, fileId: string): Promise<DownloadResult> {
    const caller = await this.getCallerContext(callerId);

    const file = await this.uploadedFileRepo.findOneBy({ id: fileId });
    if (!file) throw notFound();

    const allowed = await this.canDownload(caller, file);
    if (!allowed) {
      throw forbiddenVisibility();
    }

    const content = await this.readFromDisk(file.objectKey);
    return { file, content };
  }

  /**
   * 供其余四实体的 service 层校验"引用的 fileId 是否存在"（《任务卡》C-4
   * "四附件接线"：字段已能存字符串则无需改实体，仅在 service 层校验 fileId
   * 存在性即可）。只校验存在性，不做归属/权限判断——归属校验是各业务模块
   * 自己的职责（如"这个 fileId 是不是当前调用者上传的"）。
   */
  async assertFileExists(fileId: string): Promise<void> {
    const exists = await this.uploadedFileRepo.findOneBy({ id: fileId });
    if (!exists) {
      throw notFound("引用的文件不存在，检查一下上传是否成功");
    }
  }

  /**
   * G57：供匿名公开投放读取文件字节（调用方恒为
   * `../public/public.service.ts`——G57 落地时是 `getWorkCover()` 单一调用
   * 点；G62 新增 `getLandingHero()` 第二个调用点，同一文件、同一模式：先用
   * `PublicProjectionReader` 的 published-only 查询判定可见性，再调用本方法
   * 取字节，不重复发明授权逻辑）。
   *
   * 红线核对：本方法**自身不做任何权限判断**——不是 `canDownload()` 的匿名
   * 版本，也不检查 `entityType`/`entityId`。调用方必须已经在自己的查询层
   * （R9"过滤在查询层"，《数据模型》§16）确认"这个 fileId 现在允许被匿名
   * 请求看到"，本方法只负责按 `fileId` 取元数据+字节——与
   * `assertFileExists()`（只校验存在性，不做权限判断）同一职责边界，不是
   * 新发明的授权模型。误用（在未做可见性判定的路径上调用本方法）等同绕过
   * R9，代码评审须重点核查：调用点必须全部落在 `../public/public.service.ts`
   * 内，且每个调用点前必须有对应 reader 方法的 published-only 查询兜底
   * （当前 2 个：`getWorkCoverFileId()`/`getLandingHeroFileId()`）。
   */
  async readForTrustedPublicServing(fileId: string): Promise<DownloadResult | null> {
    const file = await this.uploadedFileRepo.findOneBy({ id: fileId });
    if (!file) return null;
    const content = await this.readFromDisk(file.objectKey);
    return { file, content };
  }

  /**
   * 供业务模块在"上传时已知归属"或"稍后引用"场景下回填 `entityType`/
   * `entityId`（可选能力，供后续接线卡调用；本卡自身四接线均走"最小改动"
   * 路径，见交付报告，未必需要调用本方法）。
   */
  async bindToEntity(
    fileId: string,
    entityType: UploadedFileEntityType,
    entityId: string,
  ): Promise<void> {
    const file = await this.uploadedFileRepo.findOneBy({ id: fileId });
    if (!file) throw notFound("引用的文件不存在，检查一下上传是否成功");
    file.entityType = entityType;
    file.entityId = entityId;
    await this.uploadedFileRepo.save(file);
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

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  private isDHOrEquipmentManager(roleCodes: RoleCode[]): boolean {
    return (
      this.isDHPlus(roleCodes) || roleCodes.includes("+EM")
    );
  }

  /** G62：与 `../landing/landing.controller.ts` 整个模块 `@VisibilityScope("IC")` 同一判据（`"IC"` 精确 token 匹配 instructor/chair）。 */
  private isChairOrInstructor(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("IC");
  }

  /**
   * R9 细粒度下载权限：上传者本人恒可下载；否则按 `entityType` 复用对应
   * 业务模块既有的粗粒度角色判据（不新发明可见性规则，见各分支注释）。
   * `entityType`/`entityId` 尚未绑定（上传后还未引用业务实体）时，只有
   * 上传者本人可下载。
   */
  private async canDownload(
    caller: { member: Member; roleCodes: RoleCode[] },
    file: UploadedFile,
  ): Promise<boolean> {
    if (file.uploaderMemberId === caller.member.id) return true;
    if (!file.entityType || !file.entityId) return false;

    switch (file.entityType) {
      case "borrow_record": {
        // 与 `../equipment/equipment.service.ts` `returnBorrowRecord()`/
        // `listBorrowRecords()` 同一判据：借用人本人或 DH+/+EM 可见。
        if (this.isDHOrEquipmentManager(caller.roleCodes)) return true;
        const record = await this.borrowRecordRepo.findOneBy({ id: file.entityId });
        return record?.borrowerMemberId === caller.member.id;
      }
      case "timetable_submission": {
        // 与 `../org/timetable/timetable.service.ts` `isDHPlus()` 判据一致
        // （`+PL` 组内代填场景的精细范围判断不在本卡范围内，DH+ 覆盖既有
        // 粗粒度管理可见性；课表归属人本人恒可见）。
        if (this.isDHPlus(caller.roleCodes)) return true;
        const submission = await this.timetableSubmissionRepo.findOneBy({
          id: file.entityId,
        });
        return submission?.memberId === caller.member.id;
      }
      case "recruitment_application": {
        // 与 `../recruitment/recruitment.controller.ts` 全部端点权限一致
        // （`DH+`，报名人当时尚非系统成员，不存在"本人下载"场景）。
        return this.isDHPlus(caller.roleCodes);
      }
      case "badge": {
        // 与 `../contribution/contribution.controller.ts` `GET /badges`
        // 权限一致（`SELF|DH+|ST`，任意已登录成员皆可见——徽章是公开展示
        // 的荣誉信息，非隐私数据）。
        return true;
      }
      case "landing_hero": {
        // G62：landing 图没有单一"归属人"概念（主席/指导老师共同维护同一
        // 单例 landing 内容），与其余四类"归属人本人+粗粒度角色"模型不同，
        // 判据直接等价于"有权编辑 landing"——同
        // `../landing/landing.controller.ts` 整个模块
        // `@VisibilityScope("IC")` 一致（包含还未 publish 的草稿图，供
        // admin 编辑页预览用；不放宽成任意已登录成员，`badge` 的"公开展示
        // 无隐私"前提在这里不成立——hero 图在 publish 前是未公开草稿）。
        return this.isChairOrInstructor(caller.roleCodes);
      }
      default:
        return false;
    }
  }

  private async saveToDisk(objectKey: string, buffer: Buffer): Promise<void> {
    const dir = resolveUploadDir();
    await mkdir(dir, { recursive: true });
    await writeFile(this.diskPath(objectKey), buffer);
  }

  private async readFromDisk(objectKey: string): Promise<Buffer> {
    return readFile(this.diskPath(objectKey));
  }

  /**
   * 磁盘路径拼接——`objectKey` 恒为服务端生成的 uuid（`randomUUID()`），
   * 不接受任何外部输入直接拼路径，天然不存在路径穿越风险（不依赖
   * `path.basename()` 等事后清洗，源头上就没有可控输入进入路径拼接）。
   */
  private diskPath(objectKey: string): string {
    return path.join(resolveUploadDir(), objectKey);
  }
}

/** 供测试/运维脚本探测文件是否已真实落盘（不导出到 controller）。 */
export async function uploadedFileExistsOnDisk(objectKey: string): Promise<boolean> {
  try {
    await stat(path.join(resolveUploadDir(), objectKey));
    return true;
  } catch {
    return false;
  }
}

/** 供测试清理磁盘产物。 */
export async function deleteUploadedFileFromDisk(objectKey: string): Promise<void> {
  try {
    await unlink(path.join(resolveUploadDir(), objectKey));
  } catch {
    // 文件本就不存在时忽略（测试清理场景）。
  }
}

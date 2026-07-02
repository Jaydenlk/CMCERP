// `privacy/` 模块核心业务逻辑 — 《接口》§3.12 全部端点 + `AuditLog` 写入统一
// 入口。
//
// 红线核对（《任务卡》T04 禁止触碰清单，逐条对应实现位置）：
// 1. `recordAuditLog()` 是全仓库唯一允许写 `AuditLog` 的入口——校验
//    `actionType='view_other_member_data'` 时 `targetMemberId`/`justification`
//    必填（《数据模型》§14.1），业务模块不得绕过本方法直接
//    `auditLogRepo.save()`。
// 2. `GET /audit-logs` 权限固定为 `DH+|+SA`（部长/主席/管理员均可访问），
//    权限声明在 `privacy.controller.ts` 的 `@VisibilityScope('DH+|+SA')`，
//    本文件不重复判断角色（角色判断收敛在 `VisibilityGuard`），禁止在这里
//    再加一层"仅 IC|+SA"之类的收窄判断。
// 3. `getAuditSelfCheck()` 只按 `targetMemberId=self` 过滤，且断言返回结果
//    全部含 `justification`（《接口》§3.12 行4 判据："若发现某条越权查询
//    记录缺失 justification → 判定为...实现缺陷"），这条断言本身就是
//    `recordAuditLog()` 校验生效的回归哨兵。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import { AuditLog, AuditActionType } from "./entities/audit-log.entity";
import {
  DataRetentionCategory,
  DataRetentionCleanupAction,
  DataRetentionConfig,
} from "./entities/data-retention-config.entity";
import { markAuditWritten } from "./audit-context.util";
import { validationFailed } from "../auth/http-error.util";

const MAX_PAGE_SIZE = 100;

export interface RecordAuditLogInput {
  actorMemberId: string;
  actionType: AuditActionType;
  targetEntityType: string;
  targetEntityId: string;
  targetMemberId?: string | null;
  justification?: string | null;
}

export interface GetAuditLogsQuery {
  actorMemberId?: string;
  targetMemberId?: string;
  actionType?: AuditActionType;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface PagedResult<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
}

const DATA_RETENTION_CATEGORIES: DataRetentionCategory[] = [
  "timetable",
  "conversation_record",
  "business_record_archive",
];

@Injectable()
export class PrivacyService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepo: Repository<AuditLog>,
    @InjectRepository(DataRetentionConfig)
    private readonly retentionConfigRepo: Repository<DataRetentionConfig>,
  ) {}

  // ---------------------------------------------------------------------
  // AuditLog 写入统一入口（供本模块与其余业务模块调用）
  // ---------------------------------------------------------------------

  /**
   * @param manager 若调用方已在自己的数据库事务内（如离队清理任务、纠纷
   *   排查查询与本次审计写入必须同事务落盘），传入该事务的 `EntityManager`，
   *   本方法用它取 repository 而非模块默认注入的连接，确保写入落在同一个
   *   事务里；不传则使用默认连接（适用于本模块自身几个非事务性端点）。
   */
  async recordAuditLog(
    input: RecordAuditLogInput,
    manager?: EntityManager,
  ): Promise<AuditLog> {
    if (input.actionType === "view_other_member_data") {
      if (!input.targetMemberId) {
        throw validationFailed("越权查看他人数据必须指明被查看的成员");
      }
      if (!input.justification) {
        throw validationFailed("越权查看他人数据必须填写查看理由");
      }
    }

    const repo = manager ? manager.getRepository(AuditLog) : this.auditLogRepo;
    const entity = repo.create({
      actorMemberId: input.actorMemberId,
      actionType: input.actionType,
      targetEntityType: input.targetEntityType,
      targetEntityId: input.targetEntityId,
      targetMemberId: input.targetMemberId ?? null,
      justification: input.justification ?? null,
    });
    return repo.save(entity);
  }

  /**
   * `recordAuditLog()` 的便捷封装：写入成功后立即调用
   * `markAuditWritten(request)`，供 `AuditInterceptor` 判定"本次越权查询是否
   * 已留痕"。业务模块（越权查询对话记录等场景）应调用本方法而非直接调
   * `recordAuditLog()`，否则 Interceptor 仍会拦截响应（见
   * `interceptors/audit.interceptor.ts` 文件头注释）。
   */
  async recordAuditLogAndMark(
    input: RecordAuditLogInput,
    request: unknown,
    manager?: EntityManager,
  ): Promise<AuditLog> {
    const row = await this.recordAuditLog(input, manager);
    markAuditWritten(request);
    return row;
  }

  // ---------------------------------------------------------------------
  // GET /audit-logs — 权限 `DH+|+SA`，由 controller 的 `@VisibilityScope`
  // + `VisibilityGuard` 把关，本方法不重复判断角色。
  // ---------------------------------------------------------------------

  async getAuditLogs(query: GetAuditLogsQuery): Promise<PagedResult<AuditLog>> {
    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize =
      query.pageSize && query.pageSize > 0
        ? Math.min(query.pageSize, MAX_PAGE_SIZE)
        : 20;

    const qb = this.auditLogRepo.createQueryBuilder("log");
    if (query.actorMemberId) {
      qb.andWhere("log.actorMemberId = :actorMemberId", {
        actorMemberId: query.actorMemberId,
      });
    }
    if (query.targetMemberId) {
      qb.andWhere("log.targetMemberId = :targetMemberId", {
        targetMemberId: query.targetMemberId,
      });
    }
    if (query.actionType) {
      qb.andWhere("log.actionType = :actionType", { actionType: query.actionType });
    }
    if (query.from) {
      qb.andWhere("log.createdAt >= :from", { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere("log.createdAt <= :to", { to: new Date(query.to) });
    }

    qb.orderBy("log.createdAt", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [data, total] = await qb.getManyAndCount();
    return { data, meta: { page, pageSize, total } };
  }

  // ---------------------------------------------------------------------
  // GET /privacy/audit-self-check — 权限 `SELF`
  // ---------------------------------------------------------------------

  /**
   * 判据（《接口》§3.12 行4）：仅返回涉及自己 `targetMemberId` 的审计记录，
   * 且这些记录必有 `justification`——若发现缺失，视为
   * `recordAuditLog()` 校验被绕过的实现缺陷，此处直接断言抛错而非静默
   * 过滤掉坏数据（暴露问题而不是掩盖问题）。
   */
  async getAuditSelfCheck(selfMemberId: string): Promise<AuditLog[]> {
    const rows = await this.auditLogRepo.find({
      where: { targetMemberId: selfMemberId },
      order: { createdAt: "DESC" },
    });
    const missingJustification = rows.some((row) => !row.justification);
    if (missingJustification) {
      throw new Error(
        "[privacy] 发现越权查询审计记录缺失 justification，违反《架构》§5 privacy/ 危险区不变量",
      );
    }
    return rows;
  }

  // ---------------------------------------------------------------------
  // GET /privacy/retention-config、PATCH /privacy/retention-config/:dataCategory
  // — 权限 `+SA`
  // ---------------------------------------------------------------------

  async getRetentionConfigs(): Promise<DataRetentionConfig[]> {
    return this.retentionConfigRepo.find({ order: { dataCategory: "ASC" } });
  }

  async updateRetentionConfig(
    dataCategory: string,
    dto: { retentionDays: number; cleanupAction: DataRetentionCleanupAction },
  ): Promise<DataRetentionConfig> {
    if (!DATA_RETENTION_CATEGORIES.includes(dataCategory as DataRetentionCategory)) {
      throw validationFailed("这个数据类别不存在，检查一下拼写");
    }
    const category = dataCategory as DataRetentionCategory;

    let config = await this.retentionConfigRepo.findOne({
      where: { dataCategory: category },
    });
    if (!config) {
      config = this.retentionConfigRepo.create({ dataCategory: category });
    }
    config.retentionDays = dto.retentionDays;
    config.cleanupAction = dto.cleanupAction;
    return this.retentionConfigRepo.save(config);
  }
}

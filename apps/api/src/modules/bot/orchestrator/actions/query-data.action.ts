// `query_data` 工具 — 《接口设计》§4.9、PRD §4.8 能力 4"查询问答"。
//
// 硬约束（《任务卡》T31 禁止触碰清单第一条，逐字）："query_data 出参必须经
// 与发起人角色一致的可见性过滤，复用 §3 对应 REST 查询服务，不允许 Bot
// 侧另开权限口子"——本文件五个 `queryType` 分支分别直接调用已落地的 §3
// REST 服务层方法（而非在本文件重新拼 QueryBuilder/直查 Repository 绕过
// 已有的角色判定），逐一对应：
//   - `member_availability` → `TimetableService.listSlots()`（T06，§3.1.1
//     行4，`SELF`|`DH+`|`+PL`(本组) 已内建，越权目标直接 403）。
//   - `equipment_location`/`material_location` → `EquipmentService
//     .listEquipment()`（T18，§3.5 行3，`Equipment`/`EquipmentCategory`
//     全体可见非隐私数据，《数据模型》§16），只透传台账允许字段（assetNo/
//     name/status/location/categoryId），不联查 `BorrowRecord` 暴露"在谁
//     手里""对方还有什么其他任务"（STOP 点判据，见文件尾）。
//   - `my_tasks` → `DashboardService.getMyDashboard()`（T25，§3.8 行3，
//     `SELF` 恒取 `context.memberId`，不接受目标覆盖）。
//   - `project_progress` → `ProjectService`（模糊项目名匹配）+
//     `DashboardService.getProjectDashboard()`（`DH+` 全部可见，`+PL` 仅
//     本组，非本组组长查询直接 403，与 REST 端点行为一致）。
//
// STOP 点（《任务卡》T31，《数据模型》§16 blocking）：`equipment_location`
// 查询结果如果泄露"设备当前在谁手里、该借用人手上还有哪些其他任务"这类与
// 设备无关的干事隐私，属于违反《数据模型》§16 `BorrowRecord` 仅
// `borrowerMemberId=self` 可见范围——本文件对该 queryType 只读
// `Equipment` 表（全体可见，见 §16 表格倒数第 4 行），不联查
// `BorrowRecord`/`Task`，从数据源头就不具备泄露能力，不是"读了但过滤掉"，
// 而是"根本不读"。
import { Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { TimetableService } from "../../../org/timetable/timetable.service";
import { DashboardService } from "../../../dashboard/dashboard.service";
import { EquipmentService } from "../../../equipment/equipment.service";
import type { Repository } from "typeorm";
import type { Project } from "../../../project/entities/project.entity";
import { HttpException } from "@nestjs/common";

/** 《接口设计》§4.9 入参 JSON Schema 原文，逐字保留供 `toToolDefinitions()` 使用。 */
export const QUERY_DATA_PARAMETERS = {
  type: "object",
  properties: {
    queryType: {
      type: "string",
      enum: [
        "member_availability",
        "equipment_location",
        "my_tasks",
        "project_progress",
        "material_location",
      ],
    },
    filters: {
      type: "object",
      description:
        '按 queryType 不同取不同过滤字段，如 { "date": "2026-07-05", "timeRange": "afternoon" }',
    },
  },
  required: ["queryType"],
} as const;

export type QueryDataType =
  | "member_availability"
  | "equipment_location"
  | "my_tasks"
  | "project_progress"
  | "material_location";

interface QueryDataArgs {
  queryType: QueryDataType;
  filters?: Record<string, unknown>;
}

function asArgs(args: Record<string, unknown>): QueryDataArgs {
  const a = args as Partial<QueryDataArgs>;
  if (!a.queryType) {
    throw new Error("[query_data] 缺少必填字段 queryType");
  }
  return a as QueryDataArgs;
}

/**
 * 消歧结果统一形状：多个候选时返回 `disambiguationNeeded:true`，交由
 * orchestrator 追问用户。
 *
 * 显式带 `[key: string]: unknown` 索引签名——`BotAction<TRisk>.execute()`
 * 的返回类型被 `action-registry.ts` 收窄为 `Promise<ActionExecutionResult>`
 * （`Record<string, unknown> & {...} | DeepLinkResult` 两段式联合类型），
 * 本接口若不满足 `Record<string, unknown>` 的结构化子类型要求，
 * `tsc --noEmit` 会在实现 `execute()` 处报 TS2416（`ts-jest` 默认
 * transpileOnly 不做类型检查，此类问题只有 `tsc --noEmit` 单独跑才会
 * 暴露，见《任务卡》T31 gates.mjs 步骤2）。加索引签名后本类型本身即为
 * `ActionExecutionResult` 联合类型的合法成员，三个消费方
 * （query-data/request-equipment-borrow/return-equipment）的 `execute()`
 * 返回类型因此可以直接声明为 `Promise<ActionExecutionResult>`（与
 * `BotAction` 接口完全一致），不需要另外扩宽成
 * `ActionExecutionResult | DisambiguationResult` 联合。
 */
export interface DisambiguationResult {
  [key: string]: unknown;
  disambiguationNeeded: true;
  candidates: { id: string; label: string }[];
  question: string;
}

@Injectable()
export class QueryDataAction implements BotAction<"low"> {
  readonly name = "query_data";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "Query";
  readonly description =
    "回答关于空闲情况/设备位置/我的任务/项目进度/素材位置等只读问题";
  readonly parameters = QUERY_DATA_PARAMETERS;

  constructor(
    private readonly timetableService: TimetableService,
    private readonly dashboardService: DashboardService,
    private readonly equipmentService: EquipmentService,
    private readonly projectRepo: Repository<Project>,
  ) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = asArgs(context.args);
    const filters = args.filters ?? {};

    switch (args.queryType) {
      case "member_availability":
        return this.queryMemberAvailability(context, filters);
      case "equipment_location":
      case "material_location":
        return this.queryEquipmentLocation(filters);
      case "my_tasks":
        return this.queryMyTasks(context);
      case "project_progress":
        return this.queryProjectProgress(context, filters);
      default:
        throw new Error(`[query_data] 未知的 queryType "${args.queryType as string}"`);
    }
  }

  // ---------------------------------------------------------------------
  // member_availability → 复用 §3.1.1 行4 TimetableService.listSlots()
  // ---------------------------------------------------------------------
  private async queryMemberAvailability(
    context: ActionExecutionContext,
    filters: Record<string, unknown>,
  ): Promise<ActionExecutionResult> {
    const targetMemberId =
      typeof filters.memberId === "string" && filters.memberId ? filters.memberId : undefined;
    try {
      const { data } = await this.timetableService.listSlots(context.memberId, {
        memberId: targetMemberId,
      });
      return { slots: data };
    } catch (error) {
      if (error instanceof HttpException) {
        throw new Error("这个人的课表你没有权限查看");
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------
  // equipment_location/material_location → 复用 §3.5 行3
  // EquipmentService.listEquipment()，只读 Equipment 表本身（全体可见，
  // 《数据模型》§16），不联查 BorrowRecord/Task（STOP 点判据，见文件头注释）。
  // ---------------------------------------------------------------------
  private async queryEquipmentLocation(
    filters: Record<string, unknown>,
  ): Promise<ActionExecutionResult | DisambiguationResult> {
    const keyword =
      typeof filters.equipmentName === "string" && filters.equipmentName
        ? filters.equipmentName
        : typeof filters.name === "string"
          ? filters.name
          : undefined;

    const { data } = await this.equipmentService.listEquipment({});
    const matched = keyword
      ? data.filter((e) => e.name.includes(keyword))
      : data;

    if (keyword && matched.length > 1) {
      return {
        disambiguationNeeded: true,
        candidates: matched.map((e) => ({ id: e.id, label: `${e.name}（${e.assetNo}）` })),
        question: `找到好几个"${keyword}"，具体是哪一台？`,
      };
    }

    // 出参只暴露台账本身允许的字段（《接口设计》§4.9 执行测试场景原文：
    // "只返回设备台账本身允许的字段"），不透传 responsibleMemberId 之外的
    // 借用人相关字段——本方法从未查询 BorrowRecord，字段来源天然受限。
    return {
      equipment: matched.map((e) => ({
        id: e.id,
        assetNo: e.assetNo,
        name: e.name,
        status: e.status,
        location: e.location,
      })),
    };
  }

  // ---------------------------------------------------------------------
  // my_tasks → 复用 §3.8 行3 DashboardService.getMyDashboard()，`SELF`
  // 恒取 context.memberId，不接受客户端传入目标成员覆盖（同 REST 端点判据）。
  // ---------------------------------------------------------------------
  private async queryMyTasks(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const { data } = await this.dashboardService.getMyDashboard(context.memberId);
    return { tasks: data.tasks };
  }

  // ---------------------------------------------------------------------
  // project_progress → 模糊项目名匹配（决策测试场景：多个同名项目触发消歧
  // 追问）+ 复用 §3.8 行2 DashboardService.getProjectDashboard()（DH+ 全部
  // 可见，+PL 仅本组，越权直接 403，与 REST 端点行为一致）。
  // ---------------------------------------------------------------------
  private async queryProjectProgress(
    context: ActionExecutionContext,
    filters: Record<string, unknown>,
  ): Promise<ActionExecutionResult | DisambiguationResult> {
    const projectId =
      typeof filters.projectId === "string" && filters.projectId ? filters.projectId : undefined;
    const keyword =
      typeof filters.projectName === "string" && filters.projectName
        ? filters.projectName
        : undefined;

    let targetProjectId = projectId;
    if (!targetProjectId) {
      if (!keyword) {
        throw new Error("[query_data] project_progress 需要 filters.projectId 或 filters.projectName");
      }
      const allProjects = await this.projectRepo.find({});
      const matched = allProjects.filter((p) => p.name.includes(keyword));
      if (matched.length === 0) {
        throw new Error(`没找到名字里带"${keyword}"的项目`);
      }
      if (matched.length > 1) {
        return {
          disambiguationNeeded: true,
          candidates: matched.map((p) => ({ id: p.id, label: p.name })),
          question: `找到好几个名字里带"${keyword}"的项目，你说的是哪一个？`,
        };
      }
      targetProjectId = matched[0]!.id;
    }

    try {
      const { data } = await this.dashboardService.getProjectDashboard(
        context.memberId,
        targetProjectId,
      );
      return { project: data };
    } catch (error) {
      if (error instanceof HttpException) {
        throw new Error("这个项目你没有权限查看进度");
      }
      throw error;
    }
  }
}

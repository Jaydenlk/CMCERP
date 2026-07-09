// `request_equipment_borrow` 工具 — 《接口设计》§4.13、PRD §4.8 能力 6。
//
// 硬约束（《任务卡》T31 禁止触碰清单第二条，逐字）："用户说'我要借相机'
// 未指定型号/时间时，禁止随意挑选台账中第一台提交申请，必须先追问"——本
// 文件 `resolveEquipmentId()` 在 `equipmentName` 匹配到 0 台或 ≥2 台可借
// 设备时，一律返回 `disambiguationNeeded:true` 交由 orchestrator 追问，
// **不存在**"匹配多台时默认取第一条"这一分支。
//
// 决策/执行分离（§4.0 第3点不变量）：真正的写入落在已落地的 §3.5 行6
// `EquipmentService.createBorrowRecord()`（T18），本文件只负责
// `equipmentName`（自然语言）→ `equipmentId`（DB 主键）解析与错误转译，
// 不重复实现冲突检测/分级审批逻辑。
//
// 执行测试场景（§4.13 原文）：目标时段已被占用时，Bot 回复直接复用 PRD §7
// 示例场景化文案风格，不透传 `RESOURCE_CONFLICT` 原始错误码——
// `EquipmentService.createBorrowRecord()` 抛出的 `resourceConflictEquipment()`
// 本身已经是场景化人话文案（"这个时间段这个设备已经被别人借走了，试试换个
// 时间？"，见 `../../../equipment/equipment.service.ts` 213行），本文件
// 直接透传该 `message`（HttpException 已经是人话，无需二次转译成不同文案），
// 只保证不泄露 `code:"RESOURCE_CONFLICT"` 字段本身。
import { Injectable, HttpException } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { EquipmentService } from "../../../equipment/equipment.service";
import type { DisambiguationResult } from "./query-data.action";

/** 《接口设计》§4.13 入参 JSON Schema 原文。 */
export const REQUEST_EQUIPMENT_BORROW_PARAMETERS = {
  type: "object",
  properties: {
    equipmentName: { type: "string", description: "自然语言设备名称，如'相机'/'稳定器'" },
    requestedStartAt: { type: "string", format: "date-time" },
    requestedEndAt: { type: "string", format: "date-time" },
    relatedTaskId: { type: "string" },
  },
  required: ["equipmentName", "requestedStartAt", "requestedEndAt"],
} as const;

interface RequestBorrowArgs {
  equipmentName: string;
  requestedStartAt: string;
  requestedEndAt: string;
  relatedTaskId?: string;
}

function asArgs(args: Record<string, unknown>): RequestBorrowArgs {
  const a = args as Partial<RequestBorrowArgs>;
  if (!a.equipmentName || !a.requestedStartAt || !a.requestedEndAt) {
    throw new Error(
      "[request_equipment_borrow] 缺少必填字段 equipmentName/requestedStartAt/requestedEndAt，" +
        "GLM 不应在信息不足时调用本工具，应先追问用户借哪台/什么时候用",
    );
  }
  return a as RequestBorrowArgs;
}

@Injectable()
export class RequestEquipmentBorrowAction implements BotAction<"low"> {
  readonly name = "request_equipment_borrow";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "BorrowRecord";
  readonly description = "提交设备借用申请（低价值一键借用/高价值提交审批），需明确设备型号与借用时间段";
  readonly parameters = REQUEST_EQUIPMENT_BORROW_PARAMETERS;

  constructor(private readonly equipmentService: EquipmentService) {}

  async execute(
    context: ActionExecutionContext,
  ): Promise<ActionExecutionResult | DisambiguationResult> {
    const args = asArgs(context.args);

    const resolved = await this.resolveEquipmentId(args.equipmentName);
    if ("disambiguationNeeded" in resolved) {
      return resolved;
    }

    try {
      const { borrowRecord } = await this.equipmentService.createBorrowRecord(context.memberId, {
        equipmentId: resolved.equipmentId,
        requestedStartAt: args.requestedStartAt,
        requestedEndAt: args.requestedEndAt,
        relatedTaskId: args.relatedTaskId,
      });
      return { borrowRecordId: borrowRecord.id, status: borrowRecord.status };
    } catch (error) {
      if (error instanceof HttpException) {
        // 透传服务层已经是人话的 message（PRD §7 场景化文案，见文件头
        // 注释），只丢弃 code 字段本身，不重新拼一份文案制造"双份真相"。
        const response = error.getResponse();
        const message =
          isRecord(response) && isRecord(response.error) && typeof response.error.message === "string"
            ? response.error.message
            : "这次申请没能提交，稍后再试试";
        throw new HumanReadableBorrowError(message);
      }
      throw error;
    }
  }

  /**
   * 《任务卡》禁止触碰清单第二条核心落点：0台→提示"没找到"；1台→直接确定；
   * ≥2台（同名同类别多台）→ 必须消歧追问，禁止随意挑第一台。
   */
  private async resolveEquipmentId(
    equipmentName: string,
  ): Promise<{ equipmentId: string } | DisambiguationResult> {
    const { data } = await this.equipmentService.listEquipment({});
    // 只在"可借"状态里匹配（available）——已借出/维修/报废/预留的同名设备
    // 不应作为可申请候选出现，否则会把用户导向一台实际不可借的设备。
    const matched = data.filter((e) => e.name.includes(equipmentName) && e.status === "available");

    if (matched.length === 0) {
      throw new Error(`没找到叫"${equipmentName}"的可借设备，换个关键词再试试？`);
    }
    if (matched.length > 1) {
      return {
        disambiguationNeeded: true,
        candidates: matched.map((e) => ({ id: e.id, label: `${e.name}（${e.assetNo}）` })),
        question: `"${equipmentName}"现在有好几台可以借，是哪一台？`,
      };
    }
    return { equipmentId: matched[0]!.id };
  }
}

/** 转译成人话的借用申请错误——`orchestrator.service.ts` 据此拼装自然语言回复，不透传内部错误码。 */
export class HumanReadableBorrowError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

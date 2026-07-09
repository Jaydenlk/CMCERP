// `return_equipment` 工具 — 《接口设计》§4.14、PRD §4.8 能力 6。
//
// 决策/执行分离（§4.0 第3点不变量）：真正的写入落在已落地的 §3.5 行10
// `EquipmentService.returnBorrowRecord()`（T18），本文件只负责
// `borrowRecordId`/`equipmentName`（自然语言，二选一）→ 具体某一条
// `BorrowRecord` 的解析与消歧，不重复实现状态机守卫。
//
// 决策测试场景（§4.14 原文）：用户名下同时有多台借用中设备且只说"我把
// 相机还了"，须正确消歧到具体哪一条 `BorrowRecord`——若同类别（按设备名）
// 下只有一台在借则可直接确定，无需追问；若有多台同类别在借必须追问。
//
// 执行测试场景（§4.14 原文）：归还后 `Equipment.status` 回到 `available`
// 且逾期记录（若有）正确保留 `overdueReminderSentAt` 历史，不因归还清空
// 逾期痕迹——本文件不修改 `overdueReminderSentAt`，直接透传
// `EquipmentService.returnBorrowRecord()` 的落库结果（该方法本身也从不
// 触碰该字段，见 `../../../equipment/equipment.service.ts`
// `returnBorrowRecord()` 只写 `status`/`returnedAt`），本工具层没有另开
// 一条绕过该字段保留逻辑的写路径。
import { Injectable, HttpException } from "@nestjs/common";
import type { Repository } from "typeorm";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../action-registry";
import { EquipmentService } from "../../../equipment/equipment.service";
import type { Equipment } from "../../../equipment/entities/equipment.entity";
import type { BorrowRecord } from "../../../equipment/entities/borrow-record.entity";
import type { DisambiguationResult } from "./query-data.action";

/** 《接口设计》§4.14 入参 JSON Schema 原文：`borrowRecordId` 或 `equipmentName` 二选一。 */
export const RETURN_EQUIPMENT_PARAMETERS = {
  type: "object",
  properties: {
    borrowRecordId: { type: "string" },
    equipmentName: { type: "string", description: "自然语言设备名称，如'相机'/'稳定器'" },
  },
} as const;

interface ReturnEquipmentArgs {
  borrowRecordId?: string;
  equipmentName?: string;
}

function asArgs(args: Record<string, unknown>): ReturnEquipmentArgs {
  const a = args as Partial<ReturnEquipmentArgs>;
  if (!a.borrowRecordId && !a.equipmentName) {
    throw new Error("[return_equipment] 缺少必填字段：borrowRecordId 或 equipmentName 至少一个");
  }
  return a as ReturnEquipmentArgs;
}

/** 在借（未归还）状态集合——归还消歧只在这些状态里找，已归还/驳回的记录不计入候选。 */
const IN_PROGRESS_STATUSES: readonly BorrowRecord["status"][] = [
  "pending_approval",
  "approved",
  "picked_up",
  "overdue",
];

@Injectable()
export class ReturnEquipmentAction implements BotAction<"low"> {
  readonly name = "return_equipment";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "BorrowRecord";
  readonly description = "归还名下正在借用的设备";
  readonly parameters = RETURN_EQUIPMENT_PARAMETERS;

  constructor(
    private readonly equipmentService: EquipmentService,
    private readonly borrowRecordRepo: Repository<BorrowRecord>,
    private readonly equipmentRepo: Repository<Equipment>,
  ) {}

  async execute(
    context: ActionExecutionContext,
  ): Promise<ActionExecutionResult | DisambiguationResult> {
    const args = asArgs(context.args);

    const resolved = args.borrowRecordId
      ? { borrowRecordId: args.borrowRecordId }
      : await this.resolveBorrowRecordId(context.memberId, args.equipmentName!);
    if ("disambiguationNeeded" in resolved) {
      return resolved;
    }

    try {
      const { borrowRecord } = await this.equipmentService.returnBorrowRecord(
        context.memberId,
        resolved.borrowRecordId,
      );
      return { returned: true, returnedAt: borrowRecord.returnedAt };
    } catch (error) {
      if (error instanceof HttpException) {
        throw new Error("这条借用记录没法归还，可能不是你的记录或者已经还过了");
      }
      throw error;
    }
  }

  /**
   * 《接口设计》§4.14 决策测试场景核心落点：调用者名下"进行中"借用记录
   * 按设备名分组——同类别（同名）下只有一台在借可直接确定，多台必须追问。
   */
  private async resolveBorrowRecordId(
    callerId: string,
    equipmentName: string,
  ): Promise<{ borrowRecordId: string } | DisambiguationResult> {
    const myRecords = await this.borrowRecordRepo.find({ where: { borrowerMemberId: callerId } });
    const inProgress = myRecords.filter((r) => IN_PROGRESS_STATUSES.includes(r.status));

    const withEquipmentName: { record: BorrowRecord; equipment: Equipment }[] = [];
    for (const record of inProgress) {
      const equipment = await this.equipmentRepo.findOneBy({ id: record.equipmentId });
      if (equipment && equipment.name.includes(equipmentName)) {
        withEquipmentName.push({ record, equipment });
      }
    }

    if (withEquipmentName.length === 0) {
      throw new Error(`你名下没有正在借用的"${equipmentName}"，看看是不是记错名字了`);
    }
    if (withEquipmentName.length > 1) {
      return {
        disambiguationNeeded: true,
        candidates: withEquipmentName.map((entry) => ({
          id: entry.record.id,
          label: `${entry.equipment.name}（${entry.equipment.assetNo}）`,
        })),
        question: `你名下有好几台"${equipmentName}"在借，还的是哪一台？`,
      };
    }
    return { borrowRecordId: withEquipmentName[0]!.record.id };
  }
}

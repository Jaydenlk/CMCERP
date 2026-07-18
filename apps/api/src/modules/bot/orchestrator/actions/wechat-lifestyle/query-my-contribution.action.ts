// `query_my_contribution` 工具 — W2（docs/26 §5 生活化只读接入大脑）新增，
// 任务书范围"贡献"一项。
//
// R9 判据（同 `query-data.action.ts` 头部注释同一红线，逐字延续）：出参
// 必须经与发起人角色一致的可见性过滤，复用 §3 已落地的 REST 查询服务
// （`ContributionService.getLedger()`，C-1 三档可见性："干事只见自己/DH+
// 见更多"，见该方法头部注释与 G3/G6 用户拍板记录），不允许 Bot 侧另开权限
// 口子、不重新实现三档判断逻辑。
//
// **R9 锚点是 `context.memberId`，不是 GLM 产出的 `args.memberId`**：
// `context.memberId` 由 `OrchestratorService.resolveMember()` 服务端解析
// （微信通道经 `MemberWechatBinding(status=ACTIVE)` 反查，不接受消息内容/
// GLM 参数伪造，见 `orchestrator.service.ts` `resolveMember()` 注释），本
// action 把它作为 `getLedger()` 的 `callerId` 参数（"我是谁"）；`args.memberId`
// （若 GLM 从用户话术里解析出"查一下 XX 的贡献度"）只作为 `query.memberId`
// （"我想查谁"）传入，`ContributionService.getLedger()` 内部会用真实
// `callerId` 与 `targetMemberId` 比对做权限判断——即使某天 GLM 被诱导产出
// `args.memberId = 攻击者自己的 id` 试图"扮成自己查自己"，`callerId` 仍然是
// 服务端解析出的真实身份，判断不受 GLM 参数影响。
import { HttpException, Injectable } from "@nestjs/common";
import type {
  ActionExecutionContext,
  ActionExecutionResult,
  BotAction,
} from "../../action-registry";
import { ContributionService } from "../../../../contribution/contribution.service";

export const QUERY_MY_CONTRIBUTION_PARAMETERS = {
  type: "object",
  properties: {
    memberId: {
      type: "string",
      description:
        "可选，查询指定成员的贡献度流水（仅部长及以上可查他人，干事只能查自己，不传则默认查自己）",
    },
    fromDate: { type: "string", description: "起始日期 ISO8601，可选" },
    toDate: { type: "string", description: "结束日期 ISO8601，可选" },
  },
} as const;

interface QueryMyContributionArgs {
  memberId?: string;
  fromDate?: string;
  toDate?: string;
}

@Injectable()
export class QueryMyContributionAction implements BotAction<"low"> {
  readonly name = "query_my_contribution";
  readonly riskLevel = "low" as const;
  readonly targetEntityType = "ContributionLedger";
  readonly description =
    "查询本人（或部长及以上可查他人）的贡献度流水（按 C-1 既有三档可见性规则）";
  readonly parameters = QUERY_MY_CONTRIBUTION_PARAMETERS;

  constructor(private readonly contributionService: ContributionService) {}

  async execute(context: ActionExecutionContext): Promise<ActionExecutionResult> {
    const args = context.args as QueryMyContributionArgs;
    try {
      // 服务端解析身份作为 callerId，见文件头注释"R9 锚点"一节——绝不用
      // args.memberId 顶替 context.memberId。
      const { data } = await this.contributionService.getLedger(context.memberId, {
        memberId: args.memberId,
        fromDate: args.fromDate,
        toDate: args.toDate,
      });
      return { entries: data };
    } catch (error) {
      if (error instanceof HttpException) {
        throw new Error("你没有权限查看这个人的贡献度");
      }
      throw error;
    }
  }
}

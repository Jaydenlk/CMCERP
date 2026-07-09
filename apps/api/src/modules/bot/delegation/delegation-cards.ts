// 委托编排专用卡片构造 — 《任务卡》T48b，docs/09 §3.3 步骤②④⑤⑥。
//
// 复用 `../orchestrator/bot-reply-card.ts` 的 `buildStructuredCard()`
// （T47 已定稿的卡片 JSON 2.0 构造器，本文件不重新发明卡片 schema），本文件
// 只收敛"委托场景专属的字段/按钮组合"，与 `buildConfirmationCard()`
// （高风险 action 通用确认卡）并列、职责不同：本文件的按钮 `value` 携带
// `delegationId`（而非 `botActionLogId`），供 `handleCardAction()` 按
// `value` 里出现的 key 区分路由到 `DelegationOrchestratorService` 还是
// 既有 `confirmation-flow.ts`（详见 `delegation-orchestrator.service.ts`
// 头部"会话路由"注释）。
import { buildStructuredCard } from "../orchestrator/bot-reply-card";
import type { CardPayload } from "../../im-gateway/im-channel-adapter.interface";

/** ②外呼卡片：bot 主动发给目标 A，说明来龙去脉（docs/09 §3.3 步骤②原文用词）。 */
export function buildDelegationOutreachCard(params: {
  initiatorName: string;
  purposeText: string;
}): CardPayload {
  return buildStructuredCard({
    title: "有人托我找你",
    template: "blue",
    summary:
      `你好，${params.initiatorName} 想请你：${params.purposeText}\n` +
      "你方便吗？几时行？直接跟我说就行，我会帮忙转达。",
  });
}

/** 追问卡片（收集阶段多轮追问，docs/09 §3.3 步骤③"可多轮追问"）。 */
export function buildDelegationFollowUpCard(params: { question: string }): CardPayload {
  return buildStructuredCard({
    title: "还需要确认一下",
    template: "blue",
    summary: params.question,
  });
}

/** ①D1 target_unreachable：回发起人，A 未绑定 ERP，不外呼陌生账号。 */
export function buildDelegationTargetUnreachableCard(params: {
  targetName: string;
  purposeText: string;
}): CardPayload {
  return buildStructuredCard({
    title: "暂时联系不上对方",
    template: "orange",
    summary:
      `"${params.targetName}"还没绑定 ERP 账号，我没法直接帮你联系ta。\n` +
      `事由：${params.purposeText}\n` +
      "麻烦你直接联系对方，或者等ta绑定账号后再委托我。",
  });
}

/** ④D2 落地必经确认：回发起人的拟落地结果确认卡（[确认执行][改期][取消]）。 */
export function buildDelegationConfirmCard(params: {
  delegationId: string;
  targetName: string;
  purposeText: string;
  collectedSummary: string;
}): CardPayload {
  return buildStructuredCard({
    title: "对方回复了，请确认",
    template: "orange",
    summary:
      `已经跟 ${params.targetName} 沟通了"${params.purposeText}"，结果如下：\n` +
      params.collectedSummary,
    fields: [{ label: "拟落地", value: "确认后我会帮你把结果落实下去" }],
    buttons: [
      {
        text: "确认执行",
        type: "primary",
        value: { delegationId: params.delegationId, decision: "confirm" },
      },
      {
        text: "改期",
        type: "default",
        value: { delegationId: params.delegationId, decision: "reschedule" },
      },
      {
        text: "取消",
        type: "danger",
        value: { delegationId: params.delegationId, decision: "cancel" },
      },
    ],
  });
}

/** ⑤回报卡片：落地完成后回双方汇总（docs/09 §3.3 步骤⑤）。 */
export function buildDelegationCompletedCard(params: {
  counterpartName: string;
  purposeText: string;
  collectedSummary: string;
  isInitiator: boolean;
}): CardPayload {
  return buildStructuredCard({
    title: "委托已完成",
    template: "green",
    summary: params.isInitiator
      ? `已经帮你跟 ${params.counterpartName} 沟通并落实"${params.purposeText}"：\n${params.collectedSummary}`
      : `你和 ${params.counterpartName} 的"${params.purposeText}"已经确认完成，感谢配合！`,
  });
}

/** ⑥超时提醒卡片：提醒 A 一次（docs/09 §3.3 步骤⑥）。 */
export function buildDelegationReminderCard(params: {
  initiatorName: string;
  purposeText: string;
}): CardPayload {
  return buildStructuredCard({
    title: "麻烦回复一下",
    template: "orange",
    summary: `提醒一下～${params.initiatorName} 还在等你回复"${params.purposeText}"，麻烦抽空回一下～`,
  });
}

/** ⑥超时终态：回报发起人（换人/改期/取消，docs/09 §3.3 步骤⑥）。 */
export function buildDelegationTimedOutCard(params: {
  delegationId: string;
  targetName: string;
  purposeText: string;
}): CardPayload {
  return buildStructuredCard({
    title: "对方一直没回复",
    template: "orange",
    summary: `已经提醒过 ${params.targetName} 了，但ta一直没回复"${params.purposeText}"。`,
    buttons: [
      {
        text: "换人",
        type: "default",
        value: { delegationId: params.delegationId, decision: "change_target" },
      },
      {
        text: "改期再问",
        type: "default",
        value: { delegationId: params.delegationId, decision: "reschedule" },
      },
      {
        text: "取消",
        type: "danger",
        value: { delegationId: params.delegationId, decision: "cancel" },
      },
    ],
  });
}

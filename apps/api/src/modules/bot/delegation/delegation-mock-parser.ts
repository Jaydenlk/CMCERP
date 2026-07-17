// GLM(mock) 委托语义解析 — 《任务卡》T48b 交付物，docs/09 §3.3 步骤①③。
//
// 《任务卡》显式要求"GLM 用 mock（不真调 GLM，配额纪律）；委托意图/A回应
// 解析用 mock 固定规则验证编排逻辑"——本文件不接入 `llm/` 模块的
// `LlmService.chat()`（该入口是 GLM function-calling 工具选择场景，语义与
// "从一句中文里抽取目标人姓名+事由"不同），而是独立的固定规则解析器，
// 同 `orchestrator/actions/*.mock-rules.ts` 一样"用可控方式验证编排逻辑"
// 的精神，但因为委托解析产出的不是 `ToolCall` 而是"目标人+事由"这样的
// 结构化数据，不适合套用 `MockRule`（其签名回传 `ChatMessage[]→ToolCall[]`），
// 故本文件是独立的小型规则集，供 `delegation-orchestrator.service.ts` 直接
// 调用（单一职责：解析与编排分离，同《行为纪律》§3 开发原则第1条）。
//
// 规则设计（用户原话"去找 A 约…"）：
// - 委托意图检测：文本含"去找"/"帮我找"/"帮我约"/"去跟"等引导词 +
//   紧跟的姓名 token，视为委托意图命中。
// - 目标人抽取：委托触发词与"约"/"问"/"说"等动词之间的中文姓名片段。
// - 事由抽取：动词之后到句尾的剩余文本（去除语气词）。
// - A 回应解析：在委托上下文中，A 的自然语言回复若含时间表达式（"周X
//   下午/上午/晚上"、"明天"、"后天"、具体时刻如"3点"/"15:00"）视为
//   "事由已解决"（`resolved:true`），否则视为仍需追问（`resolved:false`），
//   贴合 docs/09 D4"会议场景 bot 问'你几时方便'，A 说'周四下午'，GLM 解析"
//   这一具体例子。

/** 委托发起意图解析结果。 */
export interface DelegationIntentParseResult {
  /** 是否命中委托意图（文本里有没有"帮我去找 XX 约/问/说…"这类结构）。 */
  isDelegationIntent: boolean;
  /** 抽取出的目标人姓名（未命中时为空字符串）。 */
  targetName: string;
  /** 抽取出的事由原文（未命中时为空字符串）。 */
  purposeText: string;
}

/** 委托触发词（"去找"/"帮我找"/"帮我约"/"去跟"/"帮我去跟"），按长度降序匹配避免子串截断歧义。 */
const DELEGATION_TRIGGER_WORDS = ["帮我去找", "帮我去跟", "帮我找", "帮我约", "去找", "去跟"] as const;

/** 触发词与事由之间的动词候选（"约"/"问"/"说"/"确认"），按长度降序。 */
const DELEGATION_VERB_WORDS = ["确认一下", "确认", "约一下", "约", "问一下", "问", "说一下", "说"] as const;

/**
 * `purposeText` 长度上限（安全修复，2026-07-17，跨用户委托注入漏洞，见
 * `DELIVERY-SEC-INJECT.md`）。此前动词之后到句尾的全部文本不设长度限制，
 * 原样经 `delegation-orchestrator.service.ts` 写入目标人 A 的会话历史——
 * 上限本身不能杜绝注入（结构性防线是 `ConversationSession.originatedFrom`
 * 隔离，见该字段头部注释），只是压低单次委托可携带的注入文本预算。
 * 200 字符足够覆盖真实事由场景（"确认下周三的场地预定和设备清单，需要带
 * 无人机和三脚架"一类完整句子远短于此），显著收紧攻击者能塞进 B 的 bot
 * 会话历史里的单条文本上限。
 */
export const MAX_PURPOSE_TEXT_LENGTH = 200;

/** 截断标记——显式可见，不静默截断（用户令：截断要让人能看出原文被裁剪过）。 */
const PURPOSE_TEXT_TRUNCATION_SUFFIX = "……（原文过长，已截断）";

function truncatePurposeText(raw: string): string {
  if (raw.length <= MAX_PURPOSE_TEXT_LENGTH) {
    return raw;
  }
  return `${raw.slice(0, MAX_PURPOSE_TEXT_LENGTH)}${PURPOSE_TEXT_TRUNCATION_SUFFIX}`;
}

/**
 * 委托意图检测 + 目标/事由抽取（docs/09 §3.3 步骤①）。
 *
 * 示例："帮我去找张三约一下周会时间" → { isDelegationIntent:true,
 * targetName:"张三", purposeText:"周会时间" }。
 */
export function parseDelegationIntent(text: string): DelegationIntentParseResult {
  const trimmed = text.trim();
  const trigger = DELEGATION_TRIGGER_WORDS.find((w) => trimmed.includes(w));
  if (!trigger) {
    return { isDelegationIntent: false, targetName: "", purposeText: "" };
  }

  const afterTrigger = trimmed.slice(trimmed.indexOf(trigger) + trigger.length);
  const verb = DELEGATION_VERB_WORDS.find((w) => afterTrigger.includes(w));
  if (!verb) {
    return { isDelegationIntent: false, targetName: "", purposeText: "" };
  }

  const verbIndex = afterTrigger.indexOf(verb);
  const targetName = afterTrigger.slice(0, verbIndex).trim();
  const purposeTextRaw = afterTrigger.slice(verbIndex + verb.length).trim();

  if (!targetName || !purposeTextRaw) {
    return { isDelegationIntent: false, targetName: "", purposeText: "" };
  }

  return { isDelegationIntent: true, targetName, purposeText: truncatePurposeText(purposeTextRaw) };
}

/** A 在委托上下文中的自然语言回应解析结果（docs/09 D4）。 */
export interface DelegationResponseParseResult {
  /** 事由是否已解决（含可识别的时间表达式等结构化信息）。 */
  resolved: boolean;
  /** 归纳出的结构化要点（写入 `Delegation.collectedContext`）。 */
  summary: string;
  /** `resolved:false` 时，供 bot 继续追问 A 的问题文案。 */
  followUpQuestion?: string;
}

/** 时间表达式识别（周几/上午下午晚上/明天后天/几点，覆盖 D4 例子"周四下午"）。 */
const TIME_EXPRESSION_PATTERN =
  /(周[一二三四五六日天]|星期[一二三四五六日天]|明天|后天|今天|上午|下午|晚上|\d{1,2}[:：]\d{2}|\d{1,2}点)/;

/** 拒绝/婉拒关键词（视为事由已"解决"——结论是"对方拒绝"，需回报发起人，不再空转追问）。 */
const DECLINE_PATTERN = /(不.{0,2}方便|没空|不行|拒绝|改天吧|算了)/;

/**
 * B（委托目标）回应原文写入 `summary` 时的长度上限（安全修复，B→A 跨用户
 * 委托注入，2026-07-18，见 `DELIVERY-G50-B2A.md`；对称于上方
 * `MAX_PURPOSE_TEXT_LENGTH` 已有先例，同一 200 字符值）。此前
 * `parseDelegationTargetResponse()` 把 `text.trim()`（B 的完整原文，B 完全
 * 可控）原样拼进 `summary`（`对方回应：${trimmed}`），无长度限制——`summary`
 * 经 `delegation-orchestrator.service.ts.handleTargetResponse()` 写入发起人
 * A 的 direct 会话，任意长度的 B 原文都会被逐字送入 A 的 bot 消息历史。
 * 上限本身同样不是结构性防线（结构性防线是写入侧的
 * `contentType:'forwarded_message'` 标记 + 读侧 `loadRecentHistory()` 排除，
 * 见 `delegation-orchestrator.service.ts`/`orchestrator.service.ts` 对应
 * 注释），只是压低单条 B 回应能塞进 `summary`/`Delegation.collectedContext`
 * 的文本预算（纵深防御第二层）。
 */
export const MAX_TARGET_RESPONSE_LENGTH = 200;

/** 截断标记——显式可见，不静默截断（同 `PURPOSE_TEXT_TRUNCATION_SUFFIX` 约定）。 */
const TARGET_RESPONSE_TRUNCATION_SUFFIX = "……（原文过长，已截断）";

function truncateTargetResponse(raw: string): string {
  if (raw.length <= MAX_TARGET_RESPONSE_LENGTH) {
    return raw;
  }
  return `${raw.slice(0, MAX_TARGET_RESPONSE_LENGTH)}${TARGET_RESPONSE_TRUNCATION_SUFFIX}`;
}

/**
 * 解析目标人 A 在委托会话中的自然语言回应（docs/09 §3.3 步骤③、D4）。
 * 命中时间表达式或明确拒绝 → `resolved:true`（事由有了明确结论，无论是
 * "同意+具体时间"还是"拒绝"，都应推进到回报发起人一步，不应对着"拒绝"
 * 死循环追问）；否则 → `resolved:false`，返回追问文案供 bot 继续问 A。
 *
 * 注：模式匹配（`DECLINE_PATTERN`/`TIME_EXPRESSION_PATTERN`）在完整的
 * `trimmed` 上进行（避免截断误伤离句尾较远的关键词），只在拼进 `summary`
 * 展示文本时才应用 `truncateTargetResponse()` 长度上限。
 */
export function parseDelegationTargetResponse(
  text: string,
  purposeText: string,
): DelegationResponseParseResult {
  const trimmed = text.trim();
  const displayText = truncateTargetResponse(trimmed);

  if (DECLINE_PATTERN.test(trimmed)) {
    return { resolved: true, summary: `对方回应：${displayText}（婉拒/不方便）` };
  }

  const timeMatch = trimmed.match(TIME_EXPRESSION_PATTERN);
  if (timeMatch) {
    return { resolved: true, summary: `对方回应：${displayText}（已给出时间：${timeMatch[0]}）` };
  }

  return {
    resolved: false,
    summary: `对方回应：${displayText}（尚未给出明确时间，需追问）`,
    followUpQuestion: `关于"${purposeText}"，你具体几时方便呢？`,
  };
}

# daily-digest（T45 · knowledge 每日自动汇总）

每日凌晨（`DAILY_DIGEST_CRON_HOUR`，默认 3 点）自动采集当日工作相关记录，调
`llm/` 生成摘要，写入 `KnowledgeItem(itemType='daily_digest')`，供 T24 已建的
`GET /knowledge/daily-digests?date=<日期>` 端点查询（PRD §4.7 "自动日报"）。

## 文件

- `daily-digest.cron.ts` — 定时触发入口（`@Cron`，小时由 `DAILY_DIGEST_CRON_HOUR` 决定），仅转调 service。
- `daily-digest.service.ts` — 采集 + 摘要 + 落库；时钟经 `generateForDate(now)` 可注入。
- `daily-digest.spec.ts` — 单元测试（N≥4）。

## 环境变量（《架构》§7）

| 变量 | 含义 | 默认 |
|---|---|---|
| `DAILY_DIGEST_ENABLED` | 每日自动汇总开关；`false` 时定时任务直接跳过、不生成、不报错 | `true` |
| `DAILY_DIGEST_CRON_HOUR` | 触发小时（0-23，服务器本地时区）；非法值回退默认并告警 | `3` |

## 红线（《任务卡》T45 禁止触碰清单）

1. `digestExcludesPrivateChat` 恒为 `true`；生成内容**从不**引用私人闲聊原文
   —— service 只把"工作相关会话的结构化计数"送给 LLM，任何
   `ConversationMessage.rawText` 都不进入摘要上下文。
2. `DAILY_DIGEST_ENABLED=false` → 直接跳过，不触碰任何写操作，不报错。
3. LLM 调用异常 → 整体不留脏数据：LLM 调用先于任何落库发生（`chat()` 抛错时
   尚无 `KnowledgeItem` 被写入），落库统一在单事务内，任一步失败整体回滚。

## "工作相关内容"边界（执行期默认设计，非 STOP）

> 依据《任务卡》T45 "STOP 点"：若 "工作相关内容" 判定边界在 PRD/《数据模型》
> 均无更精确量化判据可依，采用保守默认并在本 README 标注为**执行期默认设计**，
> 不构成 STOP。

**背景**：`ConversationSession` 与 `ConversationMessage` 实体均**无**指向
`Task`/`Project` 的外键字段（已核实 `bot/entities/conversation-session.entity.ts`
仅有 `memberId`/`imChannel`/`intentCategory` 等，`conversation-message.entity.ts`
仅经 `sessionId` 关联 session）。因此《任务卡》禁止触碰清单里"仅关联到具体
`Task`/`Project` 的对话计入"无法按字面 FK join 实现——数据模型层不存在该关联字段。

**采用的保守默认代理**：以 `ConversationSession.intentCategory` 作为"是否工作相关"
的结构化代理：

- **计入日报**：`intentCategory !== 'other'`，即
  `task_lifecycle` / `timetable_ocr` / `handoff` / `query` /
  `document_generation` / `equipment_operation` / `onboarding` 七类业务意图会话。
- **排除**：`intentCategory === 'other'`（未归入任何业务意图的纯闲聊会话）一律不计入。

即便计入的工作会话，其消息也**仅参与计数**（按意图分组的条数），原文内容不进入
送 LLM 的 prompt，故私聊/闲聊原文在数据流上无从进入日报。

**若后续需要更精确的 Task/Project 级关联**：需先在数据模型层为
`ConversationSession` 增加 `taskId`/`projectId` 外键（超出 T45 范围，属数据模型
变更，应另开任务并走迁移评审），届时可把本代理替换为真实 FK 过滤。

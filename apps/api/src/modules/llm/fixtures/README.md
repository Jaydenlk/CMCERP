# llm fixtures 录制格式约定

本目录存放 `replay.provider.ts` 回放测试所需的预录制对话样本，对应
《架构》`docs/03-技术架构.md` §3.3"可控测试方案"第2点。

## 文件命名

- 每个样本一个文件，文件名以 `.fixture.json` 结尾（`replay.provider.ts`
  仅加载该后缀的文件，其余文件会被忽略）。
- 文件名本身无语义意义，真正的唯一标识是文件内容中的 `id` 字段，
  跨全部 fixture 文件不得重复。

## JSON 结构

```json
{
  "id": "唯一标识，跨全部 fixture 文件不得重复",
  "description": "人可读的场景描述，说明这是什么对话场景（可选）",
  "request": {
    "messages": [
      { "role": "system | user | assistant", "content": "..." }
    ],
    "options": {}
  },
  "response": {
    "content": "录制到的模型输出文本",
    "model": "实际生效的模型标识，如 glm-5.1",
    "usage": { "promptTokens": 0, "completionTokens": 0 }
  }
}
```

## 匹配规则（对应 `replay.provider.ts` 实现）

1. 调用方在 `ChatOptions.fixtureId` 中显式指定某个样本的 `id`
   → 精确匹配该样本，找不到则直接抛错（不静默返回兜底内容）。
2. 未指定 `fixtureId` → 按 `request.messages`（仅 `role`+`content`）与
   已加载样本做完全相等匹配；找不到同样直接抛错，并在错误信息中列出
   当前已加载的全部 `id`，便于排查是漏录了场景还是消息内容对不上。

## 录制来源与阶段划分

- **今晚阶段（无真实 `GLM_API_KEY`）**：仅允许人工手工构造少量样本
  （如 `greeting.fixture.json`），用于跑通 `replay` 路径本身的正确性；
  样本内容必须在 `description` 中如实标注"手工构造，非真实模型输出"，
  不得伪造"看起来像真实模型输出"的内容冒充真实录制
  （防假绿灯，《防降智保险方法论》机制5）。
- **EXT1（用户提供真实 Key 后）**：应使用 `LLM_PROVIDER=glm` 真实跑一遍
  PRD §4.8"示例对话"完整脚本 + 至少3个边界场景（信息严重缺失、连续追问
  超过5轮、用户中途改口），把请求/响应对写入本目录，逐步替换/补充
  今晚阶段的手工样本；此后 CI/回归测试改用 `replay` 模式重放，不重复
  消耗真实调用额度（见《架构》§3.3）。

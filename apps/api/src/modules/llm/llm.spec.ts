import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import type { ChatMessage } from "./llm.provider.interface";
import { LlmModule } from "./llm.module";
import { LlmService } from "./llm.service";
import { GlmProvider } from "./providers/glm.provider";
import { MockProvider } from "./providers/mock.provider";
import { ReplayProvider } from "./providers/replay.provider";

const ORIGINAL_ENV = process.env;

describe("LlmService", () => {
  let mockProvider: MockProvider;
  let replayProvider: ReplayProvider;
  let glmProvider: GlmProvider;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    mockProvider = new MockProvider();
    replayProvider = new ReplayProvider();
    glmProvider = new GlmProvider();
    warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    warnSpy.mockRestore();
  });

  describe("GLM_API_KEY 为空自动降级不变量（《架构》§3.3/§5）", () => {
    it("LLM_PROVIDER=glm 且 GLM_API_KEY 为空时自动降级为 mock 且打印警告日志", async () => {
      process.env.LLM_PROVIDER = "glm";
      delete process.env.GLM_API_KEY;

      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      expect(service.degraded).toBe(true);

      const result = await service.chat([{ role: "user", content: "hi" }]);
      expect(result.provider).toBe("mock");
      expect(result.degraded).toBe(true);

      expect(warnSpy).toHaveBeenCalled();
      const warnedMessages = warnSpy.mock.calls.map((call) => String(call[0]));
      expect(
        warnedMessages.some((msg) => msg.includes("降级") || msg.includes("mock")),
      ).toBe(true);
    });

    it("不因 GLM_API_KEY 为空而报错崩溃（Promise 正常 resolve）", async () => {
      process.env.LLM_PROVIDER = "glm";
      delete process.env.GLM_API_KEY;
      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      await expect(
        service.chat([{ role: "user", content: "hi" }]),
      ).resolves.toBeDefined();
    });

    it("LLM_PROVIDER 未设置时默认使用 mock，且不计入降级路径", async () => {
      delete process.env.LLM_PROVIDER;
      delete process.env.GLM_API_KEY;
      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      const result = await service.chat([{ role: "user", content: "hi" }]);
      expect(result.provider).toBe("mock");
      expect(result.degraded).toBe(false);
    });

    it("LLM_PROVIDER 为非法取值时回退为 mock 并打印警告", async () => {
      process.env.LLM_PROVIDER = "not-a-real-provider";
      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      const result = await service.chat([{ role: "user", content: "hi" }]);
      expect(result.provider).toBe("mock");
      expect(warnSpy).toHaveBeenCalled();
    });

    it("LLM_PROVIDER=glm 且 GLM_API_KEY 非空时不降级，选择 glm Provider", () => {
      process.env.LLM_PROVIDER = "glm";
      process.env.GLM_API_KEY = "real-looking-key";
      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      expect(service.degraded).toBe(false);
    });
  });

  describe("LLM_PROVIDER=mock 固定输入产出固定输出", () => {
    it("命中已注册规则时返回该规则的固定输出", async () => {
      process.env.LLM_PROVIDER = "mock";
      process.env.GLM_API_KEY = "";
      mockProvider.registerRule((messages) => {
        const last = messages.at(-1);
        return last?.content === "固定输入A" ? "固定输出A" : undefined;
      });

      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      const result = await service.chat([{ role: "user", content: "固定输入A" }]);

      expect(result.content).toBe("固定输出A");
      expect(result.provider).toBe("mock");
      expect(result.degraded).toBe(false);
    });

    it("未命中任何已注册规则时返回通用兜底响应，而非空值或崩溃", async () => {
      process.env.LLM_PROVIDER = "mock";
      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      const result = await service.chat([{ role: "user", content: "未注册过的输入" }]);
      expect(result.content).toContain("mock");
    });
  });

  describe("LLM_PROVIDER=replay 回放录制样本（fixtures/greeting.fixture.json）", () => {
    it("通过 options.fixtureId 精确匹配回放固定响应", async () => {
      process.env.LLM_PROVIDER = "replay";
      const service = new LlmService(mockProvider, replayProvider, glmProvider);

      const result = await service.chat(
        [{ role: "user", content: "任意内容，因为指定了 fixtureId" }],
        { fixtureId: "greeting-basic" },
      );

      expect(result.provider).toBe("replay");
      expect(result.content).toBe(
        "你好，我是媒体中心 ERP 系统的智能助手，可以帮你处理任务派发、课表确认、设备借还等事务。",
      );
      expect(result.model).toBe("glm-5.1");
      expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 28 });
      expect(result.degraded).toBe(false);
    });

    it("未指定 fixtureId 时按 messages 内容完全匹配回放", async () => {
      process.env.LLM_PROVIDER = "replay";
      const service = new LlmService(mockProvider, replayProvider, glmProvider);

      const messages: ChatMessage[] = [
        { role: "user", content: "你好，请介绍一下你自己" },
      ];
      const result = await service.chat(messages);

      expect(result.provider).toBe("replay");
      expect(result.content).toContain("媒体中心 ERP 系统的智能助手");
    });

    it("找不到匹配样本时直接抛错，不返回兜底内容（不静默）", async () => {
      process.env.LLM_PROVIDER = "replay";
      const service = new LlmService(mockProvider, replayProvider, glmProvider);
      await expect(
        service.chat([{ role: "user", content: "这是一个从未录制过的场景" }]),
      ).rejects.toThrow(/未找到/);
    });
  });
});

describe("MockProvider（通用规则注册框架，不含具体业务规则）", () => {
  it("registerRule 支持注册多条规则，按注册顺序优先匹配", async () => {
    const provider = new MockProvider();
    provider.registerRule(() => undefined);
    provider.registerRule((messages) =>
      messages[0]?.content === "x" ? "first-real-match" : undefined,
    );
    const result = await provider.chat([{ role: "user", content: "x" }]);
    expect(result.content).toBe("first-real-match");
  });

  it("clearRules 可清空已注册规则，恢复为兜底响应", async () => {
    const provider = new MockProvider();
    provider.registerRule(() => "会被清空的规则");
    provider.clearRules();
    const result = await provider.chat([{ role: "user", content: "任意" }]);
    expect(result.content).not.toBe("会被清空的规则");
  });
});

describe("GlmProvider（唯一允许直连 GLM5.1 API 的文件）", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.GLM_API_KEY;
    delete process.env.GLM_BASE_URL;
    delete process.env.GLM_MODEL;
    delete process.env.GLM_ENDPOINT_MODE;
  });

  it("GLM_API_KEY 为空时直接抛错，且不发起任何网络请求", async () => {
    delete process.env.GLM_API_KEY;
    const fetchSpy = jest.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/GLM_API_KEY 为空/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("成功场景：按 OpenAI 兼容格式组装请求并正确解析响应", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_BASE_URL = "https://example.test/api/v4"; // 无尾斜杠，验证自动补全
    process.env.GLM_MODEL = "glm-5.1";

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.1",
          choices: [{ message: { role: "assistant", content: "你好" } }],
          usage: { prompt_tokens: 3, completion_tokens: 5 },
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    const result = await provider.chat([{ role: "user", content: "你好" }]);

    expect(result).toEqual({
      content: "你好",
      model: "glm-5.1",
      provider: "glm",
      degraded: false,
      usage: { promptTokens: 3, completionTokens: 5 },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as
      | [string, RequestInit]
      | undefined;
    if (!call) {
      throw new Error("fetch 未被调用");
    }
    const [url, init] = call;
    expect(url).toBe("https://example.test/api/v4/chat/completions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-key",
    );
    expect(JSON.parse(init.body as string)).toEqual({
      model: "glm-5.1",
      messages: [{ role: "user", content: "你好" }],
    });
  });

  it("收到非成功状态码时抛出包含状态码与响应体的错误", async () => {
    process.env.GLM_API_KEY = "test-key";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve('{"error":"invalid api key"}'),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/401/);
  });

  it("响应缺失 choices[0].message.content 时抛出格式不符错误", async () => {
    process.env.GLM_API_KEY = "test-key";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ model: "glm-5.1", choices: [] }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/OpenAI 兼容结论不符/);
  });

  it("请求超时时中止请求并抛出超时错误（《纪律》§6 网络请求超时熔断）", async () => {
    process.env.GLM_API_KEY = "test-key";
    const fetchMock = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const abortError = new Error("aborted");
          abortError.name = "AbortError";
          reject(abortError);
        });
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }], { timeoutMs: 10 }),
    ).rejects.toThrow(/超时/);
  });
});

describe("GlmProvider（GLM_ENDPOINT_MODE=anthropic，智谱 coding plan Anthropic 兼容端点，EXT1）", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.GLM_API_KEY;
    delete process.env.GLM_BASE_URL;
    delete process.env.GLM_ANTHROPIC_BASE_URL;
    delete process.env.GLM_MODEL;
    delete process.env.GLM_ENDPOINT_MODE;
  });

  it("成功场景：打 /v1/messages、头带 x-api-key + anthropic-version，system 单列、messages 数组、max_tokens 必填", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    process.env.GLM_ANTHROPIC_BASE_URL = "https://example.test/api/anthropic"; // 无尾斜杠，验证自动补全
    process.env.GLM_MODEL = "glm-5.1";

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.2",
          content: [{ type: "text", text: "你好" }],
          usage: { input_tokens: 4, output_tokens: 6 },
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    const result = await provider.chat([
      { role: "system", content: "你是助手" },
      { role: "user", content: "你好" },
    ]);

    expect(result).toEqual({
      content: "你好",
      model: "glm-5.2",
      provider: "glm",
      degraded: false,
      usage: { promptTokens: 4, completionTokens: 6 },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as
      | [string, RequestInit]
      | undefined;
    if (!call) {
      throw new Error("fetch 未被调用");
    }
    const [url, init] = call;
    expect(url).toBe("https://example.test/api/anthropic/v1/messages");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("test-key");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers.Authorization).toBeUndefined();
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      model: "glm-5.1",
      max_tokens: expect.any(Number),
      system: "你是助手",
      messages: [{ role: "user", content: "你好" }],
    });
    expect(typeof body.max_tokens).toBe("number");
    expect(body.max_tokens as number).toBeGreaterThan(0);
  });

  it("MT-ext1a 回归：anthropic 模式绝不沿用 GLM_BASE_URL（paas/v4 地址），未设 GLM_ANTHROPIC_BASE_URL 时回退固定 anthropic 端点常量", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    // 故意只设 GLM_BASE_URL（典型 .env：openai 模式默认值 paas/v4），不设
    // GLM_ANTHROPIC_BASE_URL——修复前会错误拼出
    // "https://example.test/api/paas/v4/v1/messages"（404），修复后必须
    // 忽略 GLM_BASE_URL、落到 ANTHROPIC_DEFAULT_BASE_URL。
    process.env.GLM_BASE_URL = "https://example.test/api/paas/v4/";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.2",
          content: [{ type: "text", text: "ok" }],
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe("https://open.bigmodel.cn/api/anthropic/v1/messages");
    expect(call[0]).not.toContain("paas/v4");
  });

  it("GLM_ANTHROPIC_BASE_URL 显式设置时优先生效（覆盖固定 anthropic 端点常量）", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    process.env.GLM_ANTHROPIC_BASE_URL = "https://custom.example/anthropic";
    process.env.GLM_BASE_URL = "https://example.test/api/paas/v4/";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.2",
          content: [{ type: "text", text: "ok" }],
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe("https://custom.example/anthropic/v1/messages");
  });

  it("不设置 GLM_ENDPOINT_MODE 时默认走 openai 路径（打 chat/completions，非 v1/messages）", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_BASE_URL = "https://example.test/api/v4";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.1",
          choices: [{ message: { role: "assistant", content: "ok" } }],
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe("https://example.test/api/v4/chat/completions");
  });

  it("无 system 消息时请求体不带 system 字段", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.2",
          content: [{ type: "text", text: "ok" }],
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("system");
  });

  it("收到非成功状态码时抛出包含状态码与响应体的错误", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve('{"error":"invalid x-api-key"}'),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/401/);
  });

  it("响应缺失 content[].text 时抛出格式不符错误", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ model: "glm-5.2", content: [] }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/Anthropic Messages 结论不符/);
  });

  it("请求超时时中止请求并抛出超时错误（《纪律》§6 网络请求超时熔断）", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const abortError = new Error("aborted");
          abortError.name = "AbortError";
          reject(abortError);
        });
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }], { timeoutMs: 10 }),
    ).rejects.toThrow(/超时/);
  });

  it("GLM_API_KEY 为空时直接抛错，且不发起任何网络请求（anthropic 模式同样受此不变量约束）", async () => {
    delete process.env.GLM_API_KEY;
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchSpy = jest.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/GLM_API_KEY 为空/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("GlmProvider tool_use（T28 返修：GLM anthropic 端点原生 tool_use，实测确认支持）", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.GLM_API_KEY;
    delete process.env.GLM_BASE_URL;
    delete process.env.GLM_ANTHROPIC_BASE_URL;
    delete process.env.GLM_MODEL;
    delete process.env.GLM_ENDPOINT_MODE;
  });

  const CREATE_TASK_TOOL = {
    name: "create_task",
    description: "创建一个任务",
    parameters: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
  };

  it("anthropic 模式：options.tools 转译为 Anthropic input_schema 形状随请求体发出", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.2",
          content: [
            {
              type: "tool_use",
              id: "call_abc123",
              name: "create_task",
              input: { title: "测试任务" },
            },
          ],
          stop_reason: "tool_use",
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    const result = await provider.chat(
      [{ role: "user", content: "帮我建个任务" }],
      { tools: [CREATE_TASK_TOOL] },
    );

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as Record<string, unknown>;
    expect(body.tools).toEqual([
      {
        name: "create_task",
        description: "创建一个任务",
        input_schema: CREATE_TASK_TOOL.parameters,
      },
    ]);

    expect(result.toolCalls).toEqual([
      { id: "call_abc123", name: "create_task", arguments: { title: "测试任务" } },
    ]);
    // 纯 tool_use 响应无文本 block 时 content 应为空字符串而非 undefined/报错。
    expect(result.content).toBe("");
  });

  it("anthropic 模式：未传 options.tools 时请求体不含 tools 字段（向后兼容，不影响现有纯文本调用）", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({ model: "glm-5.2", content: [{ type: "text", text: "ok" }] }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    const result = await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("tools");
    expect(result.toolCalls).toBeUndefined();
  });

  it("openai 模式：options.tools 转译为 OpenAI function-calling 形状，choices[0].message.tool_calls 解析为统一 ToolCall[]（arguments 字符串 JSON.parse）", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_BASE_URL = "https://example.test/api/v4";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.1",
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_xyz",
                    type: "function",
                    function: {
                      name: "create_task",
                      arguments: JSON.stringify({ title: "周五拍摄" }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    const result = await provider.chat(
      [{ role: "user", content: "帮我建个任务" }],
      { tools: [CREATE_TASK_TOOL] },
    );

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as Record<string, unknown>;
    expect(body.tools).toEqual([
      { type: "function", function: CREATE_TASK_TOOL },
    ]);

    expect(result.toolCalls).toEqual([
      { id: "call_xyz", name: "create_task", arguments: { title: "周五拍摄" } },
    ]);
    expect(result.content).toBe("");
  });

  it("openai 模式：tool_calls[].function.arguments 不是合法 JSON 时抛错而非静默吞掉", async () => {
    process.env.GLM_API_KEY = "test-key";
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          model: "glm-5.1",
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: "call_bad", type: "function", function: { name: "create_task", arguments: "{not-json" } },
                ],
              },
            },
          ],
        }),
      text: () => Promise.resolve(""),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }], { tools: [CREATE_TASK_TOOL] }),
    ).rejects.toThrow(/合法 JSON/);
  });
});

describe("LlmModule 端到端 DI 装配", () => {
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("可通过 Nest DI 容器正确装配 LlmService 与三个 Provider", async () => {
    process.env = { ...ORIGINAL_ENV, LLM_PROVIDER: "mock" };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [LlmModule],
    }).compile();

    const service = moduleRef.get(LlmService);
    const result = await service.chat([{ role: "user", content: "ping" }]);
    expect(result.provider).toBe("mock");

    await moduleRef.close();
  });
});

import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import type { ChatMessage } from "./llm.provider.interface";
import { LlmModule } from "./llm.module";
import { LlmService } from "./llm.service";
import { GlmProvider } from "./providers/glm.provider";
import { MockProvider } from "./providers/mock.provider";
import { ReplayProvider } from "./providers/replay.provider";

const ORIGINAL_ENV: NodeJS.ProcessEnv = { ...process.env };

function restoreOriginalEnv(): void {
  process.env = { ...ORIGINAL_ENV };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setGlmProviderEnv(
  endpointMode: "openai" | "anthropic",
  baseUrl = "https://example.test/api/v4",
): void {
  process.env.LLM_PROVIDER = "glm";
  process.env.GLM_API_KEY = "test-key";
  process.env.GLM_MODEL = "glm-5.1";
  process.env.GLM_ENDPOINT_MODE = endpointMode;
  process.env.GLM_BASE_URL = baseUrl;
}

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
    restoreOriginalEnv();
    warnSpy.mockRestore();
  });

  describe("LLM_PROVIDER fail-closed 配置", () => {
    it("LLM_PROVIDER=glm 且 GLM_API_KEY 为空时构造即失败", () => {
      setGlmProviderEnv("openai");
      delete process.env.GLM_API_KEY;

      expect(
        () => new LlmService(mockProvider, replayProvider, glmProvider),
      ).toThrow("GLM_API_KEY");
    });

    it.each([undefined, "", "   ", "not-a-real-provider"])(
      "LLM_PROVIDER=%s 时拒绝启动，不静默回退",
      (value) => {
        process.env.LLM_PROVIDER = value;
        expect(
          () => new LlmService(mockProvider, replayProvider, glmProvider),
        ).toThrow("LLM_PROVIDER");
      },
    );

    it.each(["GLM_MODEL", "GLM_ENDPOINT_MODE", "GLM_BASE_URL"])(
      "LLM_PROVIDER=glm 时同步校验 %s",
      (name) => {
        setGlmProviderEnv("openai");
        delete process.env[name];
        expect(
          () => new LlmService(mockProvider, replayProvider, glmProvider),
        ).toThrow(name);
      },
    );

    it("mock 与 replay 仅在显式选择时生效", async () => {
      for (const providerName of ["mock", "replay"] as const) {
        process.env.LLM_PROVIDER = providerName;
        const service = new LlmService(mockProvider, replayProvider, glmProvider);
        expect(service).toBeInstanceOf(LlmService);
      }
    });

    it.each([
      ["production", "mock"],
      ["production", "replay"],
      [undefined, "mock"],
      ["staging", "replay"],
    ])(
      "NODE_ENV=%s 时拒绝 LLM_PROVIDER=%s",
      (nodeEnv, providerName) => {
        process.env.NODE_ENV = nodeEnv;
        process.env.LLM_PROVIDER = providerName;

        expect(
          () => new LlmService(mockProvider, replayProvider, glmProvider),
        ).toThrow("LLM_PROVIDER");
      },
    );

    it("环境快照不引用可变 process.env 对象", () => {
      process.env.TASK1_ENV_ISOLATION_GUARD = "mutated";
      expect(ORIGINAL_ENV.TASK1_ENV_ISOLATION_GUARD).toBeUndefined();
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

      expect(result).toEqual({
        content: "固定输出A",
        model: "mock",
        provider: "mock",
      });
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

      expect(result).toEqual({
        provider: "replay",
        content:
          "你好，我是媒体中心 ERP 系统的智能助手，可以帮你处理任务派发、课表确认、设备借还等事务。",
        model: "glm-5.1",
        usage: { promptTokens: 12, completionTokens: 28 },
      });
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
  let envSnapshot: NodeJS.ProcessEnv;

  beforeEach(() => {
    envSnapshot = { ...process.env };
    setGlmProviderEnv("openai");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...envSnapshot };
  });

  it("GLM_API_KEY 为空时直接抛错，且不发起任何网络请求", async () => {
    delete process.env.GLM_API_KEY;
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({}));

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/GLM_API_KEY.*为空/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("成功场景：按 OpenAI 兼容格式组装请求并正确解析响应", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_BASE_URL = "https://example.test/api/v4"; // 无尾斜杠，验证自动补全
    process.env.GLM_MODEL = "glm-5.1";

    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        model: "glm-5.1",
        choices: [{ message: { role: "assistant", content: "你好" } }],
        usage: { prompt_tokens: 3, completion_tokens: 5 },
      }),
    );

    const provider = new GlmProvider();
    const result = await provider.chat([{ role: "user", content: "你好" }]);

    expect(result).toEqual({
      content: "你好",
      model: "glm-5.1",
      provider: "glm",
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

  it("OpenAI 非成功响应错误只含状态码，不泄露响应体", async () => {
    process.env.GLM_API_KEY = "test-key";
    const sentinel = "OPENAI_RESPONSE_BODY_SENTINEL";
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: sentinel }, 401));

    const provider = new GlmProvider();
    const error = await provider
      .chat([{ role: "user", content: "hi" }])
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("401");
    expect((error as Error).message).not.toContain(sentinel);
  });

  it("响应缺失 choices[0].message.content 时抛出格式不符错误", async () => {
    process.env.GLM_API_KEY = "test-key";
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ model: "glm-5.1", choices: [] }));

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/OpenAI 兼容结论不符/);
  });

  it("请求超时时中止请求并抛出超时错误（《纪律》§6 网络请求超时熔断）", async () => {
    process.env.GLM_API_KEY = "test-key";
    jest.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortError = new Error("aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        }),
    );

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }], { timeoutMs: 10 }),
    ).rejects.toThrow(/超时/);
  });
});

describe("GlmProvider（GLM_ENDPOINT_MODE=anthropic，智谱 coding plan Anthropic 兼容端点，EXT1）", () => {
  const originalFetch = globalThis.fetch;
  let envSnapshot: NodeJS.ProcessEnv;

  beforeEach(() => {
    envSnapshot = { ...process.env };
    setGlmProviderEnv("anthropic", "https://example.test/api/anthropic");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...envSnapshot };
  });

  it("成功场景：打 /v1/messages、头带 x-api-key + anthropic-version，system 单列、messages 数组、max_tokens 必填", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    process.env.GLM_MODEL = "glm-5.1";

    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        model: "glm-5.2",
        content: [{ type: "text", text: "你好" }],
        usage: { input_tokens: 4, output_tokens: 6 },
      }),
    );

    const provider = new GlmProvider();
    const result = await provider.chat([
      { role: "system", content: "你是助手" },
      { role: "user", content: "你好" },
    ]);

    expect(result).toEqual({
      content: "你好",
      model: "glm-5.2",
      provider: "glm",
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

  it("anthropic 模式只使用统一 GLM_BASE_URL，不使用硬编码端点", async () => {
    process.env.GLM_BASE_URL = "https://example.test/unified-anthropic";
    const fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        jsonResponse({
          model: "glm-5.2",
          content: [{ type: "text", text: "ok" }],
        }),
      );

    const provider = new GlmProvider();
    await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe("https://example.test/unified-anthropic/v1/messages");
  });

  it.each(["GLM_BASE_URL", "GLM_MODEL", "GLM_ENDPOINT_MODE"])(
    "缺失 %s 时 fail-fast 且不发请求",
    async (name) => {
      delete process.env[name];
      const fetchSpy = jest.fn<typeof fetch>();
      globalThis.fetch = fetchSpy;

      const provider = new GlmProvider();
      await expect(
        provider.chat([{ role: "user", content: "hi" }]),
      ).rejects.toThrow(name);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("无 system 消息时请求体不带 system 字段", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        jsonResponse({
          model: "glm-5.2",
          content: [{ type: "text", text: "ok" }],
        }),
      );

    const provider = new GlmProvider();
    await provider.chat([{ role: "user", content: "hi" }]);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("system");
  });

  it("Anthropic 非成功响应错误只含状态码，不泄露响应体", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const sentinel = "ANTHROPIC_RESPONSE_BODY_SENTINEL";
    jest.spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ error: sentinel }, 401));

    const provider = new GlmProvider();
    const error = await provider
      .chat([{ role: "user", content: "hi" }])
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("401");
    expect((error as Error).message).not.toContain(sentinel);
  });

  it("响应缺失 content[].text 时抛出格式不符错误", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    jest.spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ model: "glm-5.2", content: [] }));

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/Anthropic Messages 结论不符/);
  });

  it("请求超时时中止请求并抛出超时错误（《纪律》§6 网络请求超时熔断）", async () => {
    process.env.GLM_API_KEY = "test-key";
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    jest.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortError = new Error("aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        }),
    );

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }], { timeoutMs: 10 }),
    ).rejects.toThrow(/超时/);
  });

  it("GLM_API_KEY 为空时直接抛错，且不发起任何网络请求（anthropic 模式同样受此不变量约束）", async () => {
    delete process.env.GLM_API_KEY;
    process.env.GLM_ENDPOINT_MODE = "anthropic";
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({}));

    const provider = new GlmProvider();
    await expect(
      provider.chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(/GLM_API_KEY.*为空/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("GlmProvider tool_use（T28 返修：GLM anthropic 端点原生 tool_use，实测确认支持）", () => {
  const originalFetch = globalThis.fetch;
  let envSnapshot: NodeJS.ProcessEnv;

  beforeEach(() => {
    envSnapshot = { ...process.env };
    setGlmProviderEnv("openai");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...envSnapshot };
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
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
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
    );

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
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        model: "glm-5.2",
        content: [{ type: "text", text: "ok" }],
      }),
    );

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
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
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
    );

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
    const sentinel = "TOOL_ARGUMENTS_SENTINEL";
    jest.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        model: "glm-5.1",
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_bad",
                  type: "function",
                  function: {
                    name: "create_task",
                    arguments: `{not-json-${sentinel}`,
                  },
                },
              ],
            },
          },
        ],
      }),
    );

    const provider = new GlmProvider();
    const error = await provider
      .chat([{ role: "user", content: "hi" }], { tools: [CREATE_TASK_TOOL] })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("合法 JSON");
    expect((error as Error).message).not.toContain(sentinel);
  });
});

describe("LlmModule 端到端 DI 装配", () => {
  afterEach(() => {
    restoreOriginalEnv();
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

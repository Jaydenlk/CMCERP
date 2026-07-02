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

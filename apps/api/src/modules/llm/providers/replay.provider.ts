import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Injectable } from "@nestjs/common";
import { createChatResult } from "../llm.provider.interface";
import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  ChatUsage,
  LlmProvider,
} from "../llm.provider.interface";

interface RecordedFixture {
  id: string;
  description?: string;
  request: {
    messages: ChatMessage[];
    options?: ChatOptions;
  };
  response: {
    content: string;
    model: string;
    usage?: ChatUsage;
  };
}

const FIXTURE_FILE_SUFFIX = ".fixture.json";

function normalizeMessagesKey(messages: ChatMessage[]): string {
  return JSON.stringify(
    messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
  );
}

/**
 * 读取 `fixtures/` 下人工预先录制（或从 `glm.provider.ts` 试跑获得）的真实
 * 响应，供 CI/回归测试按已录制场景重放，不重复消耗真实调用额度
 * （见《架构》§3.3"可控测试方案"第2点）。录制文件格式约定见
 * `fixtures/README.md`。
 */
@Injectable()
export class ReplayProvider implements LlmProvider {
  readonly name = "replay" as const;

  private readonly byId = new Map<string, RecordedFixture>();
  private readonly byMessagesKey = new Map<string, RecordedFixture>();

  constructor() {
    this.loadFixtures(join(__dirname, "..", "fixtures"));
  }

  private loadFixtures(fixturesDir: string): void {
    let filenames: string[];
    try {
      filenames = readdirSync(fixturesDir).filter((name) =>
        name.endsWith(FIXTURE_FILE_SUFFIX),
      );
    } catch {
      // fixtures/ 目录尚不存在或暂无样本时视为空样本集，不阻断模块启动。
      return;
    }

    for (const filename of filenames) {
      const raw = readFileSync(join(fixturesDir, filename), "utf-8");
      const fixture = JSON.parse(raw) as RecordedFixture;
      this.byId.set(fixture.id, fixture);
      this.byMessagesKey.set(
        normalizeMessagesKey(fixture.request.messages),
        fixture,
      );
    }
  }

  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResult> {
    const fixture = this.resolveFixture(messages, options);
    return createChatResult({
      content: fixture.response.content,
      model: fixture.response.model,
      provider: "replay",
      usage: fixture.response.usage,
    });
  }

  private resolveFixture(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): RecordedFixture {
    if (options?.fixtureId !== undefined) {
      const byId = this.byId.get(options.fixtureId);
      if (!byId) {
        throw new Error(
          `ReplayProvider: 未找到 fixtureId="${options.fixtureId}" 对应的录制样本，` +
            `已加载样本 id 列表：[${this.listLoadedIds()}]`,
        );
      }
      return byId;
    }

    const key = normalizeMessagesKey(messages);
    const byMessages = this.byMessagesKey.get(key);
    if (!byMessages) {
      throw new Error(
        "ReplayProvider: 未找到与本次 messages 完全匹配的录制样本，" +
          "请显式传入 options.fixtureId，或先补录对应场景的 fixture" +
          `（格式见 fixtures/README.md）。已加载样本 id 列表：[${this.listLoadedIds()}]`,
      );
    }
    return byMessages;
  }

  private listLoadedIds(): string {
    return [...this.byId.keys()].join(", ");
  }
}

import {
  BullMqFeishuWriteQueueService,
  FEISHU_CREATE_DOC_JOB_NAME,
  type FeishuQueuePort,
  isFeishuWriteBacklogged,
} from "./feishu-write-queue.service";
import { FEISHU_WRITE_RATE_LIMIT } from "./feishu-write-queue.constants";

describe("BullMqFeishuWriteQueueService", () => {
  it("persists the client token and deduplicates jobs by knowledge item ID", async () => {
    const calls: Array<{
      readonly name: string;
      readonly data: Parameters<FeishuQueuePort["add"]>[1];
      readonly options: Parameters<FeishuQueuePort["add"]>[2];
    }> = [];
    const queue: FeishuQueuePort = {
      getWaitingCount: async () => 2,
      getActiveCount: async () => 0,
      getRateLimitTtl: async () => 0,
      add: async (name, data, options) => {
        calls.push({ name, data, options });
        return { id: "job-a" };
      },
    };
    const service = new BullMqFeishuWriteQueueService(queue);
    const data = {
      knowledgeItemId: "knowledge-a",
      title: "Knowledge A",
      blocks: ["正文"],
      clientToken: "b7de8ff8-844f-4273-8528-a352ad429f3e",
    };

    await expect(service.enqueueCreateDoc(data)).resolves.toEqual({
      queued: true,
      jobId: "job-a",
      waitingCount: 3,
      backlogged: true,
    });
    expect(calls).toEqual([
      {
        name: FEISHU_CREATE_DOC_JOB_NAME,
        data,
        options: { jobId: "knowledge-a" },
      },
    ]);
  });

  it("limits compound Feishu document jobs to one per second", () => {
    expect(FEISHU_WRITE_RATE_LIMIT).toEqual({ max: 1, duration: 1000 });
  });

  it.each([
    ["idle", 0, 0, 0, false],
    ["waiting", 1, 0, 0, true],
    ["active", 0, 1, 0, true],
    ["rate limited", 0, 0, 900, true],
  ] as const)("reports real BullMQ backlog when %s", async (_name, waiting, active, ttl, expected) => {
    const queue: FeishuQueuePort = {
      getWaitingCount: async () => waiting,
      getActiveCount: async () => active,
      getRateLimitTtl: async (maxJobs) => {
        expect(maxJobs).toBe(1);
        return ttl;
      },
      add: async () => ({ id: "job-state" }),
    };
    const service = new BullMqFeishuWriteQueueService(queue);

    const result = await service.enqueueCreateDoc({
      knowledgeItemId: "knowledge-state",
      title: "State",
      blocks: [],
      clientToken: "62864ad1-71df-40fb-b9db-a44ec6e04134",
    });

    expect(result.waitingCount).toBe(waiting + 1);
    expect(result.backlogged).toBe(expected);
    expect(isFeishuWriteBacklogged(result)).toBe(expected);
  });
});

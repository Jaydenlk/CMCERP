import {
  BullMqFeishuWriteQueueService,
  FEISHU_CREATE_DOC_JOB_NAME,
  type FeishuQueuePort,
  isFeishuWriteBacklogged,
} from "./feishu-write-queue.service";
import {
  FEISHU_WRITE_BACKLOG_THRESHOLD,
  FEISHU_WRITE_RATE_LIMIT,
} from "./feishu-write-queue.constants";

describe("BullMqFeishuWriteQueueService", () => {
  it("persists the client token and deduplicates jobs by knowledge item ID", async () => {
    const calls: Array<{
      readonly name: string;
      readonly data: Parameters<FeishuQueuePort["add"]>[1];
      readonly options: Parameters<FeishuQueuePort["add"]>[2];
    }> = [];
    const queue: FeishuQueuePort = {
      getWaitingCount: async () => 2,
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

  it("reports backlog only when a job waits beyond the current one-job window", () => {
    expect(FEISHU_WRITE_BACKLOG_THRESHOLD).toBe(2);
    expect(isFeishuWriteBacklogged({ queued: true, jobId: "first", waitingCount: 1 })).toBe(false);
    expect(isFeishuWriteBacklogged({ queued: true, jobId: "second", waitingCount: 2 })).toBe(true);
  });
});

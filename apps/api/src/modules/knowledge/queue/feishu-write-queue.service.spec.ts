import {
  BullMqFeishuWriteQueueService,
  FEISHU_CREATE_DOC_JOB_NAME,
  type FeishuQueuePort,
} from "./feishu-write-queue.service";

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
});

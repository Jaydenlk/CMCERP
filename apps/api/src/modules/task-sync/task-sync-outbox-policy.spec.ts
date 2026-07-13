import { FeishuApiError } from "../integrations/feishu/feishu-api.types";
import { TASK_SYNC_RETRY_SECONDS } from "../../config/task-sync-worker.constants";
import {
  TASK_SYNC_OUTBOX_JOB_NAME,
  TaskSyncOutboxExecutionError,
  classifyTaskSyncOutboxExecutionError,
  requireTaskSyncOutboxExecutionResult,
  requireTaskSyncOutboxJob,
} from "./task-sync-outbox-contracts";
import {
  TASK_SYNC_OUTBOX_RETRY_SECONDS,
  decideTaskSyncOutboxRetry,
  taskSyncOutboxJobId,
} from "./task-sync-outbox-policy";

const OUTBOX_ID = "4f4d0877-a30b-4a73-b1d4-df506b61cd2c";

describe("TaskSync Outbox retry policy", () => {
  it("uses the shared worker retry schedule by identity", () => {
    expect(TASK_SYNC_OUTBOX_RETRY_SECONDS).toBe(TASK_SYNC_RETRY_SECONDS);
  });

  it.each([
    [1, 2, 60],
    [2, 3, 300],
    [3, 4, 1800],
  ] as const)(
    "schedules retriable attempt %i as attempt %i after %i seconds",
    (attempt, nextAttempt, delaySeconds) => {
      expect(
        decideTaskSyncOutboxRetry(attempt, {
          retriable: true,
        }),
      ).toEqual({ action: "retry", nextAttempt, delaySeconds });
    },
  );

  it("never lets Retry-After shorten the fixed delay", () => {
    expect(
      decideTaskSyncOutboxRetry(2, {
        retriable: true,
        retryAfterSeconds: 25,
      }),
    ).toEqual({ action: "retry", nextAttempt: 3, delaySeconds: 300 });
  });

  it("lets Retry-After extend the fixed delay", () => {
    expect(
      decideTaskSyncOutboxRetry(2, {
        retriable: true,
        retryAfterSeconds: 420,
      }),
    ).toEqual({ action: "retry", nextAttempt: 3, delaySeconds: 420 });
  });

  it("accepts the verified 86400-second Retry-After boundary", () => {
    expect(
      decideTaskSyncOutboxRetry(1, {
        retriable: true,
        retryAfterSeconds: 86_400,
      }),
    ).toEqual({ action: "retry", nextAttempt: 2, delaySeconds: 86_400 });
  });

  it("fails terminally after the fourth execution attempt", () => {
    expect(
      decideTaskSyncOutboxRetry(4, {
        retriable: true,
        retryAfterSeconds: 3600,
      }),
    ).toEqual({ action: "fail" });
  });

  it("fails a non-retriable error immediately", () => {
    expect(decideTaskSyncOutboxRetry(1, { retriable: false })).toEqual({
      action: "fail",
    });
  });

  it.each([0, 5, 1.5])("rejects invalid attempt %s", (attempt) => {
    expect(() =>
      decideTaskSyncOutboxRetry(attempt, { retriable: true }),
    ).toThrow("attempt");
  });

  it.each([-1, 1.5, 86_401, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid Retry-After %s",
    (retryAfterSeconds) => {
      expect(() =>
        decideTaskSyncOutboxRetry(1, {
          retriable: true,
          retryAfterSeconds,
        }),
      ).toThrow("Retry-After");
    },
  );
});

describe("TaskSync Outbox job contract", () => {
  it.each([1, 2, 3, 4] as const)(
    "builds the stable attempt %i job ID without a reserved colon",
    (attempt) => {
      const jobId = taskSyncOutboxJobId(OUTBOX_ID, attempt);

      expect(jobId).toBe(`task-sync-outbox-${OUTBOX_ID}-attempt-${attempt}`);
      expect(jobId).not.toContain(":");
    },
  );

  it.each(["not-a-uuid", "4f4d0877-a30b-1a73-b1d4-df506b61cd2c"])(
    "rejects invalid Outbox ID %s",
    (outboxId) => {
      expect(() => taskSyncOutboxJobId(outboxId, 1)).toThrow("outboxId");
    },
  );

  it("accepts only the closed execution job name and payload", () => {
    expect(
      requireTaskSyncOutboxJob(TASK_SYNC_OUTBOX_JOB_NAME, {
        outboxId: OUTBOX_ID,
        expectedAttempt: 3,
      }),
    ).toEqual({ outboxId: OUTBOX_ID, expectedAttempt: 3 });
  });

  it.each([
    ["unknown-job", { outboxId: OUTBOX_ID, expectedAttempt: 1 }],
    [TASK_SYNC_OUTBOX_JOB_NAME, null],
    [TASK_SYNC_OUTBOX_JOB_NAME, { outboxId: OUTBOX_ID, expectedAttempt: 5 }],
    [TASK_SYNC_OUTBOX_JOB_NAME, { outboxId: "bad", expectedAttempt: 1 }],
    [
      TASK_SYNC_OUTBOX_JOB_NAME,
      { outboxId: OUTBOX_ID, expectedAttempt: 1, extra: true },
    ],
  ])("rejects an unknown job contract %#", (name, data) => {
    expect(() => requireTaskSyncOutboxJob(name, data)).toThrow(
      "TaskSync Outbox job",
    );
  });
});

describe("TaskSync Outbox executor boundary", () => {
  it("runtime-validates a safe provider receipt and request ID", () => {
    expect(
      requireTaskSyncOutboxExecutionResult({
        receipt: { resourceId: "doccn-safe", revision: 17 },
        providerRequestId: "req-safe-1",
      }),
    ).toEqual({
      receipt: { resourceId: "doccn-safe", revision: 17 },
      providerRequestId: "req-safe-1",
    });
  });

  it.each([
    null,
    {},
    { receipt: null },
    { receipt: { resourceId: "" } },
    { receipt: { revision: -1 } },
    { receipt: { revision: 1.25 } },
    { receipt: { resourceId: undefined } },
    { receipt: { revision: undefined } },
    { receipt: {}, providerRequestId: undefined },
    { receipt: { secret: "must-not-pass" } },
    { receipt: {}, providerRequestId: "" },
    { receipt: {}, providerRequestId: "x".repeat(256) },
    { receipt: {}, extra: true },
  ])("rejects unsafe executor result %#", (result) => {
    expect(() => requireTaskSyncOutboxExecutionResult(result)).toThrow(
      "execution result",
    );
  });

  it("copies Feishu retriable, request ID, and Retry-After facts", () => {
    const classified = classifyTaskSyncOutboxExecutionError(
      new FeishuApiError(
        "rate_limited",
        true,
        429,
        1254290,
        "req-rate-limit",
        95,
      ),
    );

    expect(classified).toBeInstanceOf(TaskSyncOutboxExecutionError);
    expect(classified).toMatchObject({
      kind: "rate_limited",
      retriable: true,
      safeSummary: "Task sync provider request failed (rate_limited)",
      providerRequestId: "req-rate-limit",
      retryAfterSeconds: 95,
    });
  });

  it("preserves 86400 seconds and sanitizes a larger Retry-After", () => {
    const atBoundary = TaskSyncOutboxExecutionError.create({
      source: "provider",
      kind: "rate_limited",
      retriable: true,
      retryAfterSeconds: 86_400,
    });
    const aboveBoundary = classifyTaskSyncOutboxExecutionError(
      new FeishuApiError(
        "rate_limited",
        true,
        429,
        1254290,
        undefined,
        86_401,
      ),
    );

    expect(atBoundary.retryAfterSeconds).toBe(86_400);
    expect(aboveBoundary).toMatchObject({
      kind: "rate_limited",
      retriable: true,
    });
    expect(aboveBoundary.retryAfterSeconds).toBeUndefined();
  });

  it("preserves a closed execution error", () => {
    const original = TaskSyncOutboxExecutionError.create({
      source: "provider",
      kind: "timeout",
      retriable: true,
      providerRequestId: "req-timeout",
      retryAfterSeconds: 120,
    });

    expect(classifyTaskSyncOutboxExecutionError(original)).toBe(original);
  });

  it.each([
    [
      "execution_timeout",
      false,
      true,
      "Task sync executor exceeded its execution timeout",
    ],
    [
      "lease_expired",
      false,
      true,
      "Task sync Outbox execution lease expired",
    ],
    [
      "invalid_execution_result",
      true,
      false,
      "Task sync executor returned an invalid execution result",
    ],
    [
      "internal_error",
      true,
      false,
      "Task sync executor failed unexpectedly",
    ],
  ] as const)(
    "derives fixed retryability for local failure %s",
    (kind, attemptedOverride, retriable, safeSummary) => {
      const input = {
        source: "local" as const,
        kind,
        retriable: attemptedOverride,
      };
      const error = TaskSyncOutboxExecutionError.create(input);

      expect(error).toMatchObject({ kind, retriable, safeSummary });
    },
  );

  it("does not conflate a worker timeout with Feishu caller abort", () => {
    const workerTimeout = TaskSyncOutboxExecutionError.create({
      source: "local",
      kind: "execution_timeout",
    });
    const feishuAbort = classifyTaskSyncOutboxExecutionError(
      new FeishuApiError("aborted", false),
    );

    expect(workerTimeout).toMatchObject({
      kind: "execution_timeout",
      retriable: true,
    });
    expect(feishuAbort).toMatchObject({ kind: "aborted", retriable: false });
  });

  it("turns an unknown exception into a safe non-retriable error", () => {
    const sensitive = "raw-upstream-body-with-secret";
    const classified = classifyTaskSyncOutboxExecutionError(
      new Error(sensitive),
    );

    expect(classified).toMatchObject({
      kind: "internal_error",
      retriable: false,
      safeSummary: "Task sync executor failed unexpectedly",
    });
    expect(classified.safeSummary).not.toContain(sensitive);
  });

  it("drops an unsafe Feishu request ID without changing retry facts", () => {
    const classified = classifyTaskSyncOutboxExecutionError(
      new FeishuApiError(
        "server_error",
        true,
        500,
        undefined,
        "x".repeat(256),
        60,
      ),
    );

    expect(classified.retriable).toBe(true);
    expect(classified.providerRequestId).toBeUndefined();
    expect(classified.retryAfterSeconds).toBe(60);
  });
});

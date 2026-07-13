import "reflect-metadata";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { ResendHttpClient } from "../src/modules/notification/channels/email/resend-http.client";
import {
  NotificationRequiredDeliveryExecutor,
  type NotificationRequiredDeliveryDispatcher,
  type RequiredDeliveryDispatchResult,
} from "../src/modules/notification/notification-required-delivery.executor";
import {
  NotificationRequiredDeliveryStore,
  type RequiredDeliveryClaim,
} from "../src/modules/notification/notification-required-delivery.store";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Notification crash worker requires ${name}`);
  return value;
}

function send(event: string): void {
  process.send?.({ event });
}

class CrashDispatcher implements NotificationRequiredDeliveryDispatcher {
  constructor(
    private readonly client: ResendHttpClient,
    private readonly mode: "before_send" | "after_effect",
  ) {}

  async dispatch(
    claim: RequiredDeliveryClaim,
    signal: AbortSignal,
  ): Promise<RequiredDeliveryDispatchResult> {
    if (claim.channel !== "email") throw new Error("Crash worker requires an email row");
    if (this.mode === "before_send") {
      send("before_send");
      return new Promise<RequiredDeliveryDispatchResult>(() => undefined);
    }
    await this.client.send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "TaskSync incident",
      html: claim.content,
      idempotencyKey: claim.providerIdempotencyKey,
      signal,
    });
    send("provider_effect");
    return new Promise<RequiredDeliveryDispatchResult>(() => undefined);
  }
}

async function main(): Promise<void> {
  const mode = required("NOTIFICATION_CRASH_MODE");
  if (mode !== "before_send" && mode !== "after_effect") {
    throw new Error("Notification crash worker mode is invalid");
  }
  const dataSource = new DataSource({
    type: "postgres",
    url: required("NOTIFICATION_CRASH_DATABASE_URL"),
    entities: [...ALL_ENTITIES],
    synchronize: false,
    logging: false,
  });
  await dataSource.initialize();
  const store = new NotificationRequiredDeliveryStore(dataSource, {
    claimLeaseSeconds: 30,
    sendTimeoutSeconds: 5,
  });
  const dispatcher = new CrashDispatcher(
    new ResendHttpClient({
      baseUrl: new URL(required("NOTIFICATION_CRASH_RESEND_BASE_URL")),
      apiKey: "re_test",
      timeoutMs: 5_000,
    }),
    mode,
  );
  const executor = new NotificationRequiredDeliveryExecutor(store, dispatcher, {
    sendTimeoutSeconds: 5,
  });
  await executor.execute(required("NOTIFICATION_CRASH_RECORD_ID"));
  await dataSource.destroy();
}

void main().catch(() => {
  send("fatal");
  process.exitCode = 1;
});

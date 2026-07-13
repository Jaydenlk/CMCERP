import { randomUUID } from "node:crypto";
import type {
  RequiredDeliveryClaim,
  RequiredDeliveryIdentity,
} from "./notification-required-delivery.store";
import { NotificationRequiredDeliveryStore } from "./notification-required-delivery.store";

export type RequiredDeliveryDispatchResult =
  | {
      readonly status: "sent";
      readonly providerMessageId: string | null;
    }
  | {
      readonly status: "failed";
      readonly failureReason:
        | "missing_recipient_target"
        | "provider_request_failed";
    }
  | {
      readonly status: "outcome_unknown";
    };

export interface NotificationRequiredDeliveryDispatcher {
  dispatch(
    claim: RequiredDeliveryClaim,
    signal: AbortSignal,
  ): Promise<RequiredDeliveryDispatchResult>;
}

export interface NotificationRequiredDeliveryExecutorConfig {
  readonly sendTimeoutSeconds: number;
  readonly createOwner?: () => string;
}

function requireTimeoutSeconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 5 || value > 30) {
    throw new Error("Required delivery sendTimeoutSeconds is invalid");
  }
  return value;
}

export class NotificationRequiredDeliveryExecutor {
  private readonly sendTimeoutMs: number;
  private readonly createOwner: () => string;

  constructor(
    private readonly store: NotificationRequiredDeliveryStore,
    private readonly dispatcher: NotificationRequiredDeliveryDispatcher,
    config: NotificationRequiredDeliveryExecutorConfig,
  ) {
    this.sendTimeoutMs = requireTimeoutSeconds(config.sendTimeoutSeconds) * 1_000;
    this.createOwner = config.createOwner ?? randomUUID;
  }

  async execute(identity: RequiredDeliveryIdentity | string): Promise<void> {
    const id = typeof identity === "string" ? identity : identity.id;
    const owner = this.createOwner();
    const claim = await this.store.claimDue(id, owner);
    if (!claim) return;

    let result: RequiredDeliveryDispatchResult;
    try {
      result = await this.dispatchWithTimeout(claim);
    } catch {
      return;
    }

    if (result.status === "outcome_unknown") return;
    if (result.status === "failed") {
      await this.store.settleFailed(
        claim.id,
        owner,
        result.failureReason,
      );
      return;
    }
    await this.store.settleSent(claim.id, owner, result.providerMessageId);
  }

  private async dispatchWithTimeout(
    claim: RequiredDeliveryClaim,
  ): Promise<RequiredDeliveryDispatchResult> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const timeoutError = new DeliveryTimeoutError();
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(timeoutError);
      }, this.sendTimeoutMs);
    });
    try {
      try {
        const result = await Promise.race([
          this.dispatcher.dispatch(claim, controller.signal),
          timeout,
        ]);
        if (timedOut) throw timeoutError;
        return result;
      } catch (error) {
        if (timedOut) throw timeoutError;
        throw error;
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

class DeliveryTimeoutError extends Error {
  constructor() {
    super("Required delivery timed out");
    this.name = "DeliveryTimeoutError";
  }
}

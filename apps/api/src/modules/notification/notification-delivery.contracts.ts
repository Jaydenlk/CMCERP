import { createHash } from "node:crypto";

export const INCIDENT_REQUIRED_CHANNELS = Object.freeze([
  "feishu",
  "email",
] as const);
export type IncidentRequiredChannel =
  (typeof INCIDENT_REQUIRED_CHANNELS)[number];
export type IncidentNotificationPhase = "open" | "recovered";

export type NotificationDeliveryRequest =
  | { readonly mode?: "fallback" }
  | {
      readonly mode: "all_required";
      readonly channels: typeof INCIDENT_REQUIRED_CHANNELS;
      readonly deduplicationKeyPrefix: string;
    };

export const REQUIRED_DELIVERY_MAX_ATTEMPTS = 4;

export interface IncidentDeduplicationKeyPrefix {
  readonly incidentId: string;
  readonly phase: IncidentNotificationPhase;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u;
const MAX_DELIVERY_KEY_LENGTH = 255;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(record);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

function requireUuid(value: string, name: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Notification delivery ${name} must be a UUID`);
  }
  return value.toLowerCase();
}

function isPhase(value: unknown): value is IncidentNotificationPhase {
  return value === "open" || value === "recovered";
}

function isRequiredChannels(
  value: unknown,
): value is typeof INCIDENT_REQUIRED_CHANNELS {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value[0] === "feishu" &&
    value[1] === "email"
  );
}

function isDeduplicationKeyPrefix(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_DELIVERY_KEY_LENGTH ||
    CONTROL_CHARACTER.test(value)
  ) {
    return false;
  }
  const separator = value.lastIndexOf("/");
  if (separator < 0) return false;
  return (
    UUID_PATTERN.test(value.slice(0, separator)) &&
    isPhase(value.slice(separator + 1))
  );
}

export function requireNotificationDeliveryRequest(
  value: unknown,
): NotificationDeliveryRequest {
  if (value === undefined) return Object.freeze({});
  if (!isRecord(value)) {
    throw new Error("Notification delivery request is invalid");
  }
  if (hasExactKeys(value, [])) return Object.freeze({});
  if (hasExactKeys(value, ["mode"]) && value.mode === "fallback") {
    return Object.freeze({ mode: "fallback" });
  }
  if (
    hasExactKeys(value, ["mode", "channels", "deduplicationKeyPrefix"]) &&
    value.mode === "all_required" &&
    isRequiredChannels(value.channels) &&
    isDeduplicationKeyPrefix(value.deduplicationKeyPrefix)
  ) {
    return Object.freeze({
      mode: "all_required",
      channels: INCIDENT_REQUIRED_CHANNELS,
      deduplicationKeyPrefix: value.deduplicationKeyPrefix.toLowerCase(),
    });
  }
  throw new Error("Notification delivery request is invalid");
}

export function parseIncidentDeduplicationKeyPrefix(
  value: string,
): IncidentDeduplicationKeyPrefix {
  if (!isDeduplicationKeyPrefix(value)) {
    throw new Error("Notification delivery deduplicationKeyPrefix is invalid");
  }
  const separator = value.lastIndexOf("/");
  return Object.freeze({
    incidentId: requireUuid(value.slice(0, separator), "incidentId"),
    phase: value.slice(separator + 1) as IncidentNotificationPhase,
  });
}

export function incidentDeliveryKey(
  incidentId: string,
  phase: IncidentNotificationPhase,
  recipientMemberId: string,
  channel: IncidentRequiredChannel,
): string {
  if (!isPhase(phase)) {
    throw new Error("Notification delivery phase is invalid");
  }
  if (channel !== "feishu" && channel !== "email") {
    throw new Error("Notification delivery channel is invalid");
  }
  const key = `${requireUuid(incidentId, "incidentId")}/${phase}/${requireUuid(recipientMemberId, "recipientMemberId")}/${channel}`;
  if (key.length > MAX_DELIVERY_KEY_LENGTH) {
    throw new Error("Notification delivery key exceeds its database limit");
  }
  return key;
}

export function providerIdempotencyKey(deliveryKey: string): string {
  if (
    deliveryKey.length === 0 ||
    deliveryKey.length > MAX_DELIVERY_KEY_LENGTH ||
    deliveryKey.trim() !== deliveryKey ||
    CONTROL_CHARACTER.test(deliveryKey)
  ) {
    throw new Error("Notification deliveryKey is invalid");
  }
  return createHash("sha256").update(deliveryKey).digest("base64url");
}

export function providerIdempotencyWindowSeconds(
  channel: IncidentRequiredChannel,
): 3600 | 86400 {
  return channel === "feishu" ? 3_600 : 86_400;
}

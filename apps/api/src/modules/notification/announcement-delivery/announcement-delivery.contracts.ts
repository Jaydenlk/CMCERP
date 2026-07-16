// 公告投递子系统固定契约 — docs/17d §6.2 D10（幂等键）、§6.4/§9.3（固定退避）、
// §6.2 D15（expiresAt 固化）。
//
// D10 三道独立防线（终值理由句，逐字对齐卡文，不得暗示已消除重复发送风险）：
// (1) `(announcementRecipientId, channel)` 唯一约束防重复建单；
// (2) `claimedBy` + `leaseUntil` 条件 UPDATE 防止过期 worker/错误重复调用
//     覆盖状态；
// (3) provider 侧幂等当前不存在——本系统是 at-least-once 语义，飞书投递
//     存在极小概率重复发送的可能，`providerIdempotencyKey` 的价值收窄为
//     "稳定关联标识 + 跨行防重复建单 + 未来 provider 支持幂等时可直接复用"。
import { createHash } from "node:crypto";
import type { AnnouncementDeliveryChannel } from "../entities/announcement-delivery-attempt.entity";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_DELIVERY_KEY_LENGTH = 255;

function requireUuid(value: string, name: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Announcement delivery ${name} must be a UUID`);
  }
  return value.toLowerCase();
}

function requireChannel(value: AnnouncementDeliveryChannel): AnnouncementDeliveryChannel {
  if (value !== "FEISHU" && value !== "IN_APP") {
    throw new Error("Announcement delivery channel is invalid");
  }
  return value;
}

/** 格式 `${publicationId}/${memberId}/${channel}`（D10 终值，卡文 §6.2 逐字）。 */
export function announcementDeliveryKey(
  publicationId: string,
  memberId: string,
  channel: AnnouncementDeliveryChannel,
): string {
  const key = `${requireUuid(publicationId, "publicationId")}/${requireUuid(memberId, "memberId")}/${requireChannel(channel)}`;
  if (key.length > MAX_DELIVERY_KEY_LENGTH) {
    throw new Error("Announcement delivery key exceeds its database limit");
  }
  return key;
}

/**
 * `sha256(deliveryKey)` 的 base64url 编码，固定 43 字符（对齐参照实现
 * `notification-delivery.contracts.ts` 的 `providerIdempotencyKey()`，同一
 * 算法但独立函数——本卡幂等键与参照实现幂等键分属不同表/不同语义，不得
 * 共享同一函数实现被误用于跨表查询）。
 */
export function announcementProviderIdempotencyKey(deliveryKey: string): string {
  if (deliveryKey.length === 0 || deliveryKey.length > MAX_DELIVERY_KEY_LENGTH) {
    throw new Error("Announcement delivery deliveryKey is invalid");
  }
  const key = createHash("sha256").update(deliveryKey).digest("base64url");
  if (key.length !== 43) {
    throw new Error("Announcement delivery provider idempotency key must be 43 characters");
  }
  return key;
}

/**
 * 固定退避表（D11 终值，非指数退避）：第 1 次失败后 1 分钟、第 2 次 5 分钟、
 * 第 3 次及以后 15 分钟。`attemptCount` 是失败结算时已消耗的发送尝试次数
 * （settleFailed 调用时刻该行的 attemptCount，即"刚刚发生的这次失败"是第
 * 几次）。FEISHU 上限 4 次、IN_APP 上限 3 次（D8 修正），达到上限由调用方
 * （store 的 settleFailed*）直接转 `FAILED_PERMANENT`，不会调用本函数。
 */
export function retryBackoffSeconds(attemptCount: number): number {
  if (!Number.isInteger(attemptCount) || attemptCount < 1) {
    throw new Error("Announcement delivery attemptCount is invalid");
  }
  if (attemptCount === 1) return 60;
  if (attemptCount === 2) return 300;
  return 900;
}

/** WAITING_BINDING 每次重查的默认间隔（D14-C 终值：1 小时，可通过 env 调整，见 external-integrations.ts）。 */
export const DEFAULT_WAITING_BINDING_RECHECK_SECONDS = 60 * 60;

/** D15 终值：expiresAt 默认窗口小时数（可通过 `ANN2_DELIVERY_EXPIRY_HOURS` 覆盖，见 external-integrations.ts）。 */
export const DEFAULT_ANN2_DELIVERY_EXPIRY_HOURS = 72;

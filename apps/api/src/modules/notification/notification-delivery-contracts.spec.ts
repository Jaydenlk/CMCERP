import {
  INCIDENT_REQUIRED_CHANNELS,
  REQUIRED_DELIVERY_MAX_ATTEMPTS,
  incidentDeliveryKey,
  parseIncidentDeduplicationKeyPrefix,
  providerIdempotencyKey,
  providerIdempotencyWindowSeconds,
  requireNotificationDeliveryRequest,
} from "./notification-delivery.contracts";

const INCIDENT_ID = "11111111-1111-4111-8111-111111111111";
const RECIPIENT_ID = "22222222-2222-4222-8222-222222222222";

describe("incident notification delivery contracts", () => {
  it("locks all-required delivery to Feishu followed by email", () => {
    expect(INCIDENT_REQUIRED_CHANNELS).toEqual(["feishu", "email"]);
    expect(Object.isFrozen(INCIDENT_REQUIRED_CHANNELS)).toBe(true);
    expect(
      requireNotificationDeliveryRequest({
        mode: "all_required",
        channels: ["feishu", "email"],
        deduplicationKeyPrefix: `${INCIDENT_ID}/open`,
      }),
    ).toEqual({
      mode: "all_required",
      channels: ["feishu", "email"],
      deduplicationKeyPrefix: `${INCIDENT_ID}/open`,
    });
  });

  it.each([
    ["reversed", ["email", "feishu"]],
    ["missing", ["feishu"]],
    ["duplicate", ["feishu", "feishu"]],
    ["additional", ["feishu", "email", "sms"]],
  ])("rejects a %s all-required channel set", (_label, channels) => {
    expect(() =>
      requireNotificationDeliveryRequest({
        mode: "all_required",
        channels,
        deduplicationKeyPrefix: `${INCIDENT_ID}/open`,
      }),
    ).toThrow("delivery request");
  });

  it("accepts only the omitted or explicit fallback shape", () => {
    expect(requireNotificationDeliveryRequest(undefined)).toEqual({});
    expect(requireNotificationDeliveryRequest({})).toEqual({});
    expect(requireNotificationDeliveryRequest({ mode: "fallback" })).toEqual({
      mode: "fallback",
    });

    expect(() =>
      requireNotificationDeliveryRequest({
        mode: "fallback",
        channels: ["feishu", "email"],
      }),
    ).toThrow("delivery request");
  });

  it("builds the exact canonical delivery key layout", () => {
    expect(
      incidentDeliveryKey(INCIDENT_ID, "open", RECIPIENT_ID, "feishu"),
    ).toBe(`${INCIDENT_ID}/open/${RECIPIENT_ID}/feishu`);
    expect(
      incidentDeliveryKey(
        INCIDENT_ID.toUpperCase(),
        "recovered",
        RECIPIENT_ID.toUpperCase(),
        "email",
      ),
    ).toBe(`${INCIDENT_ID}/recovered/${RECIPIENT_ID}/email`);
  });

  it("parses the canonical incident prefix once for orchestration", () => {
    expect(
      parseIncidentDeduplicationKeyPrefix(`${INCIDENT_ID.toUpperCase()}/recovered`),
    ).toEqual({ incidentId: INCIDENT_ID, phase: "recovered" });
    expect(() =>
      parseIncidentDeduplicationKeyPrefix(`${INCIDENT_ID}/open/extra`),
    ).toThrow("deduplicationKeyPrefix");
  });

  it("requires UUID incident and recipient inputs", () => {
    expect(() =>
      incidentDeliveryKey("incident-1", "open", RECIPIENT_ID, "feishu"),
    ).toThrow("incidentId");
    expect(() =>
      incidentDeliveryKey(INCIDENT_ID, "open", "member-1", "email"),
    ).toThrow("recipientMemberId");
  });

  it("keeps phase and channel delivery keys distinct", () => {
    const keys = new Set([
      incidentDeliveryKey(INCIDENT_ID, "open", RECIPIENT_ID, "feishu"),
      incidentDeliveryKey(INCIDENT_ID, "open", RECIPIENT_ID, "email"),
      incidentDeliveryKey(INCIDENT_ID, "recovered", RECIPIENT_ID, "feishu"),
      incidentDeliveryKey(INCIDENT_ID, "recovered", RECIPIENT_ID, "email"),
    ]);

    expect(keys.size).toBe(4);
  });

  it("builds a deterministic unpadded 43-character base64url provider key", () => {
    const deliveryKey = incidentDeliveryKey(
      INCIDENT_ID,
      "open",
      RECIPIENT_ID,
      "feishu",
    );
    const result = providerIdempotencyKey(deliveryKey);

    expect(result).toBe("e_sKPQ_VCOJFILWzKMcckyAPQjXJH0f3jB7_nDe0fbg");
    expect(result).toHaveLength(43);
    expect(result).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(providerIdempotencyKey(deliveryKey)).toBe(result);
  });

  it.each(["", " leading", "trailing ", "safe\u0000unsafe", "x".repeat(256)])(
    "rejects an unsafe or over-limit delivery key",
    (deliveryKey) => {
      expect(() => providerIdempotencyKey(deliveryKey)).toThrow("deliveryKey");
    },
  );

  it.each([
    ["feishu", 3_600],
    ["email", 86_400],
  ] as const)("locks the %s provider idempotency window", (channel, seconds) => {
    expect(providerIdempotencyWindowSeconds(channel)).toBe(seconds);
  });

  it("locks the delivery claim ceiling at four", () => {
    expect(REQUIRED_DELIVERY_MAX_ATTEMPTS).toBe(4);
  });

  it.each([
    "not-a-prefix",
    `${INCIDENT_ID}/closed`,
    `${INCIDENT_ID}/open\u0000`,
    `${"x".repeat(256)}/open`,
  ])("rejects an invalid all-required deduplication prefix", (prefix) => {
    expect(() =>
      requireNotificationDeliveryRequest({
        mode: "all_required",
        channels: ["feishu", "email"],
        deduplicationKeyPrefix: prefix,
      }),
    ).toThrow("delivery request");
  });
});

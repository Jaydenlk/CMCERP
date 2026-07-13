import { renderTaskSyncIncidentSummary } from "./task-sync-incident-summary";

const VALID_FACTS = Object.freeze({
  type: "external_failure",
  severity: "critical",
  target: "document",
  operation: "upsert",
  errorKind: "rate_limited",
  fieldName: "title",
});

describe("renderTaskSyncIncidentSummary", () => {
  it("renders only labels selected by closed incident facts", () => {
    expect(renderTaskSyncIncidentSummary(VALID_FACTS)).toBe(
      "Task sync critical external failure: document upsert failed (rate limited), field title",
    );
  });

  it("supports the closed fact shape without an optional field", () => {
    expect(
      renderTaskSyncIncidentSummary({
        type: "missing_bitable_record",
        severity: "warning",
        target: "bitable",
        operation: "archive",
        errorKind: "not_found",
      }),
    ).toBe(
      "Task sync warning missing Bitable record: Bitable archive failed (not found)",
    );
  });

  it.each([
    "Bearer secret-token-value",
    "A complete document body that must never enter an incident summary",
    '{"code":999,"msg":"provider response body"}',
  ])("rejects arbitrary raw string input", (raw) => {
    expect(() => renderTaskSyncIncidentSummary(raw)).toThrow(
      "incident summary facts",
    );
  });

  it.each([
    "Bearer secret-token-value",
    "A complete document body that must never enter an incident summary",
    '{"code":999,"msg":"provider response body"}',
  ])("rejects arbitrary strings placed in a fact field", (raw) => {
    expect(() =>
      renderTaskSyncIncidentSummary({ ...VALID_FACTS, fieldName: raw }),
    ).toThrow("incident summary facts");
  });

  it("rejects unknown error strings instead of reflecting them", () => {
    const secret = "upstream-failed-with-api-key-secret";
    expect(() =>
      renderTaskSyncIncidentSummary({ ...VALID_FACTS, errorKind: secret }),
    ).toThrow("incident summary facts");
  });

  it("rejects extra raw facts even when all required closed facts are present", () => {
    expect(() =>
      renderTaskSyncIncidentSummary({
        ...VALID_FACTS,
        responseBody: '{"authorization":"Bearer secret"}',
      }),
    ).toThrow("incident summary facts");
  });

  it("returns an immutable primitive no longer than the incident column", () => {
    const summary = renderTaskSyncIncidentSummary(VALID_FACTS);
    expect(typeof summary).toBe("string");
    expect(summary.length).toBeLessThanOrEqual(500);
  });
});

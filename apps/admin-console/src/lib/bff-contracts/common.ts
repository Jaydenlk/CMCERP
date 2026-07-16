export interface BffErrorEnvelope {
  error: { code: string; message: string };
}

export class BffContractError extends Error {
  readonly status = 502;
  readonly code = "CONTRACT_INVALID";

  constructor() {
    super("CONTRACT_INVALID: BFF upstream response did not satisfy its contract");
    this.name = "BffContractError";
  }
}

export function internalErrorBody(): BffErrorEnvelope {
  return { error: { code: "INTERNAL_ERROR", message: "请求处理失败，请稍后重试" } };
}

export function contractErrorBody(): BffErrorEnvelope {
  return { error: { code: "CONTRACT_INVALID", message: "上游响应不符合契约" } };
}

export function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function property(value: unknown, key: string): unknown {
  return isObject(value) ? Reflect.get(value, key) : undefined;
}

export function requiredString(value: unknown, _field: string): string {
  void _field;
  if (typeof value !== "string" || value.length === 0) throw new BffContractError();
  return value;
}

export function requiredBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new BffContractError();
  return value;
}

export function requiredNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new BffContractError();
  return value;
}

export function requiredArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new BffContractError();
  return value;
}

export function errorEnvelope(value: unknown): BffErrorEnvelope {
  const error = property(value, "error");
  return {
    error: {
      code: requiredString(property(error, "code"), "error.code"),
      message: requiredString(property(error, "message"), "error.message"),
    },
  };
}

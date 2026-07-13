import {
  invalidResponse,
  optionalString,
  requiredArray,
  requiredRecord,
  requiredString,
} from "./feishu-api.types";

export const FEISHU_BITABLE_RECORD_CHANGED_EVENT_TYPE =
  "drive.file.bitable_record_changed_v1";

export interface FeishuBitableRecordChangedFieldValue {
  readonly fieldId: string;
  readonly fieldValue: string;
}

export interface FeishuBitableRecordChangedOperatorId {
  readonly openId?: string;
  readonly unionId?: string;
  readonly userId?: string;
}

export interface FeishuBitableRecordAddedAction {
  readonly action: "record_added";
  readonly recordId: string;
  readonly beforeValue?: readonly FeishuBitableRecordChangedFieldValue[];
  readonly afterValue: readonly FeishuBitableRecordChangedFieldValue[];
}

export interface FeishuBitableRecordEditedAction {
  readonly action: "record_edited";
  readonly recordId: string;
  readonly beforeValue: readonly FeishuBitableRecordChangedFieldValue[];
  readonly afterValue: readonly FeishuBitableRecordChangedFieldValue[];
}

export interface FeishuBitableRecordDeletedAction {
  readonly action: "record_deleted";
  readonly recordId: string;
  readonly beforeValue: readonly FeishuBitableRecordChangedFieldValue[];
  readonly afterValue?: readonly FeishuBitableRecordChangedFieldValue[];
}

export type FeishuBitableRecordChangedAction =
  | FeishuBitableRecordAddedAction
  | FeishuBitableRecordEditedAction
  | FeishuBitableRecordDeletedAction;

export interface FeishuBitableRecordChangedEvent {
  readonly schema: "2.0";
  readonly eventId: string;
  readonly eventType: typeof FEISHU_BITABLE_RECORD_CHANGED_EVENT_TYPE;
  readonly fileToken: string;
  readonly fileType: "bitable";
  readonly tableId: string;
  readonly operatorId: FeishuBitableRecordChangedOperatorId;
  readonly actions: readonly FeishuBitableRecordChangedAction[];
}

function parseOperatorId(value: unknown): FeishuBitableRecordChangedOperatorId {
  const operator = requiredRecord(value);
  const openId = optionalString(operator, "open_id");
  const unionId = optionalString(operator, "union_id");
  const userId = optionalString(operator, "user_id");
  if (openId === undefined && unionId === undefined && userId === undefined) {
    throw invalidResponse();
  }
  return {
    ...(openId === undefined ? {} : { openId }),
    ...(unionId === undefined ? {} : { unionId }),
    ...(userId === undefined ? {} : { userId }),
  };
}

function parseFieldValue(value: unknown): FeishuBitableRecordChangedFieldValue {
  const field = requiredRecord(value);
  const fieldValue = field.field_value;
  if (typeof fieldValue !== "string") throw invalidResponse();
  return {
    fieldId: requiredString(field, "field_id"),
    fieldValue,
  };
}

function optionalFieldValues(
  action: Record<string, unknown>,
  key: "before_value" | "after_value",
): readonly FeishuBitableRecordChangedFieldValue[] | undefined {
  if (action[key] === undefined) return undefined;
  return requiredArray(action, key).map(parseFieldValue);
}

function parseAction(value: unknown): FeishuBitableRecordChangedAction {
  const actionRecord = requiredRecord(value);
  const action = requiredString(actionRecord, "action");
  const recordId = requiredString(actionRecord, "record_id");
  const beforeValue = optionalFieldValues(actionRecord, "before_value");
  const afterValue = optionalFieldValues(actionRecord, "after_value");
  if (action === "record_added") {
    if (afterValue === undefined) throw invalidResponse();
    return {
      action,
      recordId,
      ...(beforeValue === undefined ? {} : { beforeValue }),
      afterValue,
    };
  }
  if (action === "record_edited") {
    if (beforeValue === undefined || afterValue === undefined) throw invalidResponse();
    return { action, recordId, beforeValue, afterValue };
  }
  if (action === "record_deleted") {
    if (beforeValue === undefined) throw invalidResponse();
    return {
      action,
      recordId,
      beforeValue,
      ...(afterValue === undefined ? {} : { afterValue }),
    };
  }
  throw invalidResponse();
}

export function parseFeishuBitableRecordChangedEvent(
  payload: unknown,
): FeishuBitableRecordChangedEvent {
  const envelope = requiredRecord(payload);
  if (requiredString(envelope, "schema") !== "2.0") throw invalidResponse();
  const header = requiredRecord(envelope, "header");
  if (requiredString(header, "event_type") !== FEISHU_BITABLE_RECORD_CHANGED_EVENT_TYPE) {
    throw invalidResponse();
  }
  const event = requiredRecord(envelope, "event");
  if (requiredString(event, "file_type") !== "bitable") throw invalidResponse();
  return {
    schema: "2.0",
    eventId: requiredString(header, "event_id"),
    eventType: FEISHU_BITABLE_RECORD_CHANGED_EVENT_TYPE,
    fileToken: requiredString(event, "file_token"),
    fileType: "bitable",
    tableId: requiredString(event, "table_id"),
    operatorId: parseOperatorId(event.operator_id),
    actions: requiredArray(event, "action_list").map(parseAction),
  };
}

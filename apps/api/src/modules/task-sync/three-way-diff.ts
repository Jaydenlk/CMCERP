import {
  TASK_SYNC_FIELD_NAMES,
  TASK_SYNC_FIELD_POLICY,
  type TaskSyncFieldName,
  type TaskSyncProtocolFields,
  type TaskSyncSource,
} from "./task-sync-normalizer";

type TaskSyncFieldValue = TaskSyncProtocolFields[TaskSyncFieldName];
type TaskSyncObservationKey = "baseline" | TaskSyncSource;

export type TaskSyncObservedValues = Readonly<
  Partial<Record<TaskSyncObservationKey, TaskSyncFieldValue>>
>;

export type TaskSyncFieldOutcome =
  | {
      readonly kind: "accepted";
      readonly field: TaskSyncFieldName;
      readonly source: TaskSyncSource;
      readonly value: TaskSyncFieldValue;
    }
  | {
      readonly kind: "converged";
      readonly field: TaskSyncFieldName;
      readonly sources: readonly TaskSyncSource[];
      readonly value: TaskSyncFieldValue;
    }
  | {
      readonly kind: "rejected";
      readonly field: TaskSyncFieldName;
      readonly sources: readonly TaskSyncSource[];
      readonly reason: "source_not_editable";
      readonly values: TaskSyncObservedValues;
    }
  | {
      readonly kind: "conflict";
      readonly field: TaskSyncFieldName;
      readonly sources: readonly TaskSyncSource[];
      readonly values: TaskSyncObservedValues;
    };

export interface TaskSyncDiffInput {
  readonly baseline: Readonly<Partial<TaskSyncProtocolFields>>;
  readonly erp: Readonly<Partial<TaskSyncProtocolFields>>;
  readonly document: Readonly<Partial<TaskSyncProtocolFields>>;
  readonly bitable: Readonly<Partial<TaskSyncProtocolFields>>;
}

export interface TaskSyncDiffResult {
  readonly changes: readonly TaskSyncFieldOutcome[];
}

interface ChangedObservation {
  readonly source: TaskSyncSource;
  readonly value: TaskSyncFieldValue;
}

const SOURCE_ORDER = ["erp", "document", "bitable"] as const satisfies readonly TaskSyncSource[];

function hasField(
  fields: Readonly<Partial<TaskSyncProtocolFields>>,
  field: TaskSyncFieldName,
): boolean {
  return Object.prototype.hasOwnProperty.call(fields, field);
}

function fieldValue(
  fields: Readonly<Partial<TaskSyncProtocolFields>>,
  field: TaskSyncFieldName,
): TaskSyncFieldValue | undefined {
  return fields[field];
}

function presentFieldValue(
  fields: Readonly<Partial<TaskSyncProtocolFields>>,
  field: TaskSyncFieldName,
): TaskSyncFieldValue {
  const value = fieldValue(fields, field);
  if (value === undefined) {
    throw new Error(`TaskSync observation contains undefined field: ${field}`);
  }
  return value;
}

function isSameValue(
  leftPresent: boolean,
  left: TaskSyncFieldValue | undefined,
  rightPresent: boolean,
  right: TaskSyncFieldValue | undefined,
): boolean {
  return leftPresent === rightPresent && (!leftPresent || Object.is(left, right));
}

function observedValues(
  input: TaskSyncDiffInput,
  field: TaskSyncFieldName,
): TaskSyncObservedValues {
  const values: Partial<Record<TaskSyncObservationKey, TaskSyncFieldValue>> = {};
  if (hasField(input.baseline, field)) {
    values.baseline = presentFieldValue(input.baseline, field);
  }
  for (const source of SOURCE_ORDER) {
    if (hasField(input[source], field)) {
      values[source] = presentFieldValue(input[source], field);
    }
  }
  return values;
}

function changedObservations(
  input: TaskSyncDiffInput,
  field: TaskSyncFieldName,
): ChangedObservation[] {
  const baselinePresent = hasField(input.baseline, field);
  const baselineValue = baselinePresent
    ? presentFieldValue(input.baseline, field)
    : undefined;
  const observedBy = TASK_SYNC_FIELD_POLICY[field].observedBy;

  return SOURCE_ORDER.flatMap((source): ChangedObservation[] => {
    if (!observedBy.includes(source) || !hasField(input[source], field)) return [];
    const value = presentFieldValue(input[source], field);
    if (isSameValue(baselinePresent, baselineValue, true, value)) return [];
    return [{ source, value }];
  });
}

function allChangedValuesMatch(changes: readonly ChangedObservation[]): boolean {
  const first = changes[0];
  return first !== undefined && changes.every((change) => Object.is(change.value, first.value));
}

export function diffTaskSyncFields(input: TaskSyncDiffInput): TaskSyncDiffResult {
  const changes: TaskSyncFieldOutcome[] = [];

  for (const field of TASK_SYNC_FIELD_NAMES) {
    const changed = changedObservations(input, field);
    const firstChange = changed[0];
    if (firstChange === undefined) continue;

    const sources = changed.map((observation) => observation.source);
    const values = observedValues(input, field);
    if (!allChangedValuesMatch(changed)) {
      changes.push({ kind: "conflict", field, sources, values });
      continue;
    }

    const editableBy = TASK_SYNC_FIELD_POLICY[field].editableBy;
    if (!sources.some((source) => editableBy.includes(source))) {
      changes.push({
        kind: "rejected",
        field,
        sources,
        reason: "source_not_editable",
        values,
      });
      continue;
    }

    const value = firstChange.value;
    if (changed.length === 1) {
      changes.push({ kind: "accepted", field, source: firstChange.source, value });
      continue;
    }
    changes.push({ kind: "converged", field, sources, value });
  }

  return { changes };
}

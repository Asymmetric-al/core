import type { FieldPolicyRow, FieldPolicySet } from "../field-policies/reader";
import type { Surface } from "../field-policies/taxonomy";
import type {
  HumanProjectionContext,
  ProjectionBinding,
  ProjectionCeiling,
  ProjectionContext,
  ProjectionOperation,
  ProjectionPredicate,
  ProjectionPrimitive,
  ProjectionRecord,
  ProjectionValue,
  RowScope,
} from "./types";

const wholeKey = /^[a-z_][a-z0-9_]*$/;
const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);

export function fieldKey(value: ProjectionValue): value is string {
  return (
    typeof value === "string" && wholeKey.test(value) && !unsafeKeys.has(value)
  );
}

export function reference(value: ProjectionValue): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function fields(value: ProjectionValue): value is readonly string[] {
  return Array.isArray(value) && value.every(fieldKey);
}

export function dataObject(
  value: ProjectionValue | FieldPolicyRow | FieldPolicySet | undefined,
): value is ProjectionRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isCallable(
  value: ProjectionValue | CallableFunction,
): value is CallableFunction {
  return typeof value === "function";
}

export function isPredicateArray(
  value: readonly ProjectionPredicate[],
): value is readonly ProjectionPredicate[] {
  return Array.isArray(value);
}

function isOperation(value: ProjectionValue): value is ProjectionOperation {
  return value === "read" || value === "bulk_export";
}

function isPlainPrimitive(value: unknown): value is ProjectionPrimitive {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isValuePrimitive(
  value: ProjectionValue | ProjectionContext,
): value is ProjectionPrimitive {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isSnapshotContainer(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function isValueContainer(
  value: ProjectionValue | ProjectionContext,
): value is readonly ProjectionValue[] | ProjectionRecord | ProjectionContext {
  return value !== null && typeof value === "object";
}

function isRowContainer<Row extends Readonly<Record<string, unknown>>>(
  value: Row,
): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isExplicitlyTrue(value: boolean | null | undefined): boolean {
  return value === true;
}

function isRecordObject(
  value: ProjectionRecord | null | undefined,
): value is ProjectionRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const bindingKeys = [
  "contextRef",
  "contextRevision",
  "principalId",
  "tenantId",
  "purpose",
  "surface",
  "recordType",
  "recordId",
  "sourceRef",
  "sourceRevision",
] as const;

function validBinding(binding: ProjectionBinding): boolean {
  return (
    isRecordObject(binding) &&
    bindingKeys.every(
      (key) => Object.hasOwn(binding, key) && reference(binding[key]),
    ) &&
    (binding.operation === "read" || binding.operation === "bulk_export")
  );
}

export function sameBinding(
  left: ProjectionBinding,
  right: ProjectionBinding,
): boolean {
  return (
    validBinding(left) &&
    validBinding(right) &&
    bindingKeys.every((key) => left[key] === right[key]) &&
    left.operation === right.operation
  );
}

export function parseBinding(value: ProjectionValue): ProjectionBinding | null {
  if (!dataObject(value)) {
    return null;
  }

  const contextRef = value.contextRef;
  const contextRevision = value.contextRevision;
  const principalId = value.principalId;
  const tenantId = value.tenantId;
  const purpose = value.purpose;
  const surface = value.surface;
  const recordType = value.recordType;
  const recordId = value.recordId;
  const sourceRef = value.sourceRef;
  const sourceRevision = value.sourceRevision;
  const operation = value.operation;

  if (
    !reference(contextRef) ||
    !reference(contextRevision) ||
    !reference(principalId) ||
    !reference(tenantId) ||
    !reference(purpose) ||
    !fieldKey(surface) ||
    !fieldKey(recordType) ||
    !reference(recordId) ||
    !reference(sourceRef) ||
    !reference(sourceRevision) ||
    !isOperation(operation)
  ) {
    return null;
  }

  return Object.freeze({
    contextRef,
    contextRevision,
    principalId,
    tenantId,
    purpose,
    surface,
    recordType,
    recordId,
    sourceRef,
    sourceRevision,
    operation,
  });
}

function parseFinanceCeiling(
  value: ProjectionValue,
): ProjectionCeiling["finance"] | null {
  if (value === undefined) {
    return undefined;
  }

  if (!dataObject(value)) {
    return null;
  }

  const { kind, contextRef, contextRevision, purpose } = value;

  if (
    kind !== "processor_identifier_read" ||
    !reference(contextRef) ||
    !reference(contextRevision) ||
    !reference(purpose)
  ) {
    return null;
  }

  return Object.freeze({
    kind,
    contextRef,
    contextRevision,
    purpose,
  });
}

function parseCeiling(value: ProjectionValue): ProjectionCeiling | null {
  if (!dataObject(value)) {
    return null;
  }

  const {
    contextRef,
    contextRevision,
    purpose,
    operation,
    readableFields,
    exportableFields,
    finance: rawFinance,
  } = value;

  if (
    !reference(contextRef) ||
    !reference(contextRevision) ||
    !reference(purpose) ||
    !isOperation(operation) ||
    !fields(readableFields) ||
    !fields(exportableFields)
  ) {
    return null;
  }

  const finance = parseFinanceCeiling(rawFinance);

  if (finance === null) {
    return null;
  }

  const parsed: ProjectionCeiling =
    finance === undefined
      ? {
          contextRef,
          contextRevision,
          purpose,
          operation,
          readableFields,
          exportableFields,
        }
      : {
          contextRef,
          contextRevision,
          purpose,
          operation,
          readableFields,
          exportableFields,
          finance,
        };

  return Object.freeze(parsed);
}

export function parseHumanContext(
  value: ProjectionValue,
): HumanProjectionContext | null {
  if (!dataObject(value) || value.kind !== "human") {
    return null;
  }

  const binding = parseBinding(value.binding);

  if (
    !binding ||
    !dataObject(value.current) ||
    !reference(value.current.contextRevision) ||
    !reference(value.current.sourceRevision) ||
    !dataObject(value.assignment) ||
    !reference(value.assignment.id) ||
    !reference(value.assignment.revision) ||
    !reference(value.assignment.currentRevision) ||
    !reference(value.assignment.principalId) ||
    !reference(value.assignment.tenantId) ||
    !dataObject(value.legalEntities) ||
    !reference(value.legalEntities.revision) ||
    !reference(value.legalEntities.currentRevision) ||
    !Array.isArray(value.legalEntities.ids) ||
    !value.legalEntities.ids.every(reference)
  ) {
    return null;
  }

  const ceiling = parseCeiling(value.ceiling);

  if (!ceiling) {
    return null;
  }

  return Object.freeze({
    kind: "human",
    binding,
    current: Object.freeze({
      contextRevision: value.current.contextRevision,
      sourceRevision: value.current.sourceRevision,
    }),
    assignment: Object.freeze({
      id: value.assignment.id,
      revision: value.assignment.revision,
      currentRevision: value.assignment.currentRevision,
      principalId: value.assignment.principalId,
      tenantId: value.assignment.tenantId,
    }),
    ceiling,
    legalEntities: Object.freeze({
      revision: value.legalEntities.revision,
      currentRevision: value.legalEntities.currentRevision,
      ids: Object.freeze([...value.legalEntities.ids]),
    }),
  });
}

/** Required facts are checked before any policy field can be emitted. */
export function qualified(input: {
  surface: Surface;
  recordType: string;
  row: ProjectionRecord;
  auth: HumanProjectionContext;
  scope?: RowScope;
}): boolean {
  const { auth, scope, row } = input;

  if (
    !fieldKey(input.surface) ||
    !fieldKey(input.recordType) ||
    !isRecordObject(row) ||
    !scope ||
    !sameBinding(auth.binding, scope.binding)
  ) {
    return false;
  }

  const { binding, current, assignment, ceiling, legalEntities } = auth;

  if (
    binding.surface !== input.surface ||
    binding.recordType !== input.recordType ||
    row.id !== binding.recordId ||
    row.tenant_id !== binding.tenantId ||
    current.contextRevision !== binding.contextRevision ||
    current.sourceRevision !== binding.sourceRevision
  ) {
    return false;
  }

  if (
    !reference(assignment.id) ||
    !reference(assignment.revision) ||
    assignment.revision !== assignment.currentRevision ||
    assignment.principalId !== binding.principalId ||
    assignment.tenantId !== binding.tenantId
  ) {
    return false;
  }

  if (
    ceiling.contextRef !== binding.contextRef ||
    ceiling.contextRevision !== binding.contextRevision ||
    !reference(ceiling.purpose) ||
    ceiling.purpose !== binding.purpose ||
    (ceiling.operation !== "read" && ceiling.operation !== "bulk_export") ||
    ceiling.operation !== binding.operation ||
    !fields(ceiling.readableFields) ||
    !fields(ceiling.exportableFields)
  ) {
    return false;
  }

  if (
    !reference(legalEntities.revision) ||
    legalEntities.revision !== legalEntities.currentRevision ||
    !Array.isArray(legalEntities.ids) ||
    !legalEntities.ids.every(reference)
  ) {
    return false;
  }

  if (
    !isPredicateArray(scope.predicates) ||
    !scope.predicates.every((predicate) => isCallable(predicate))
  ) {
    return false;
  }

  if (scope.legalEntity.kind === "applicable") {
    const entity = scope.legalEntity;

    if (
      !reference(entity.entityId) ||
      row.legal_entity_id !== entity.entityId ||
      entity.scopeRevision !== legalEntities.revision ||
      !legalEntities.ids.includes(entity.entityId)
    ) {
      return false;
    }
  } else if (
    row.legal_entity_id !== undefined &&
    row.legal_entity_id !== null
  ) {
    return false;
  }

  if (
    scope.ownership.kind === "applicable" &&
    (!fieldKey(scope.ownership.ownerField) ||
      row[scope.ownership.ownerField] !== binding.principalId)
  ) {
    return false;
  }

  if (
    scope.relationship.kind === "applicable" &&
    (scope.relationship.viewerId !== binding.principalId ||
      scope.relationship.recordId !== binding.recordId ||
      !isExplicitlyTrue(scope.relationship.related))
  ) {
    return false;
  }

  // Other dispositions are validated by the subtractive enforcement stage.
  return true;
}

type MutableProjectionRecord = { [key: string]: ProjectionValue };

type SnapshotTarget = ProjectionValue[] | MutableProjectionRecord;

type SnapshotFrame = {
  source: object;
  target: SnapshotTarget;
  keys: (string | symbol)[];
  index: number;
};

type RowSnapshot<Row extends Readonly<Record<string, unknown>>> = Readonly<{
  record: ProjectionRecord;
  buildProjection: (admit: (key: string) => boolean) => Partial<Row>;
}>;

function createNullProtoRecord() {
  const record: MutableProjectionRecord = {};
  Object.setPrototypeOf(record, null);

  return record;
}

function drainSnapshotStack(
  stack: SnapshotFrame[],
  ancestors: Set<object>,
): void {
  while (stack.length > 0) {
    const frame = stack.at(-1);

    if (!frame) {
      break;
    }

    if (frame.index >= frame.keys.length) {
      ancestors.delete(frame.source);
      Object.freeze(frame.target);
      stack.pop();
      continue;
    }

    const key = frame.keys[frame.index];
    frame.index += 1;

    if (key === undefined) {
      continue;
    }

    const descriptor = Object.getOwnPropertyDescriptor(frame.source, key);

    if (!descriptor || !("value" in descriptor)) {
      throw new Error("Accessor fact");
    }

    const child: unknown = descriptor.value;

    if (isPlainPrimitive(child)) {
      Object.defineProperty(frame.target, key, {
        value: child,
        enumerable: descriptor.enumerable,
        configurable: false,
        writable: false,
      });
      continue;
    }

    if (!isSnapshotContainer(child)) {
      throw new Error("Non-data fact");
    }

    if (ancestors.has(child)) {
      throw new Error("Cyclic fact");
    }

    const childIsArray = Array.isArray(child);
    const childPrototype: unknown = Object.getPrototypeOf(child);

    if (
      childPrototype !== null &&
      childPrototype !== (childIsArray ? Array.prototype : Object.prototype)
    ) {
      throw new Error("Non-data prototype");
    }

    const childTarget: SnapshotTarget = childIsArray
      ? []
      : createNullProtoRecord();

    Object.defineProperty(frame.target, key, {
      value: childTarget,
      enumerable: descriptor.enumerable,
      configurable: false,
      writable: false,
    });

    ancestors.add(child);
    stack.push({
      source: child,
      target: childTarget,
      keys: Reflect.ownKeys(child),
      index: 0,
    });
  }
}

/** Isolated frozen data for predicates: callbacks cannot mutate original private facts. */
export function snapshotValue(
  value: ProjectionValue | ProjectionContext,
  allowRootPrototype = false,
): ProjectionValue {
  if (isValuePrimitive(value)) {
    return value;
  }

  if (!isValueContainer(value)) {
    throw new Error("Non-data fact");
  }

  const isArray = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);

  if (
    !allowRootPrototype &&
    prototype !== null &&
    prototype !== (isArray ? Array.prototype : Object.prototype)
  ) {
    throw new Error("Non-data prototype");
  }

  const rootTarget: SnapshotTarget = isArray ? [] : createNullProtoRecord();
  const ancestors = new Set<object>([value]);

  const stack: SnapshotFrame[] = [
    {
      source: value,
      target: rootTarget,
      keys: Reflect.ownKeys(value),
      index: 0,
    },
  ];

  drainSnapshotStack(stack, ancestors);

  return rootTarget;
}

export function snapshotRow<Row extends Readonly<Record<string, unknown>>>(
  row: Row,
): RowSnapshot<Row> {
  if (!isRowContainer(row)) {
    throw new Error("Non-data fact");
  }

  const rootTarget = createNullProtoRecord();
  const ancestors = new Set<object>([row]);

  const stack: SnapshotFrame[] = [
    {
      source: row,
      target: rootTarget,
      keys: Reflect.ownKeys(row),
      index: 0,
    },
  ];

  drainSnapshotStack(stack, ancestors);

  return {
    record: rootTarget,
    buildProjection: (admit) => {
      const projection: Partial<Row> = {};

      for (const key of Object.keys(rootTarget)) {
        if (admit(key)) {
          Object.defineProperty(projection, key, {
            value: rootTarget[key],
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }

      return projection;
    },
  };
}

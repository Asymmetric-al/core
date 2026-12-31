const FILES = [
  "20270357366785_al1144_live_balance.sql",
  "20270357366786_al1144_support_source_scope.sql",
  "20270357366787_al1141_command_id_scope.sql",
  "20270357366788_al1142_same_time_same_request.sql",
] as const;

export type FieldFile = (typeof FILES)[number];

export const filesFrom = (first: FieldFile): readonly string[] =>
  FILES.slice(FILES.indexOf(first));

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);

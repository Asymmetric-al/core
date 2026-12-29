export const pendingDataTools = [
  "finish_data_import_plan(uuid,uuid,uuid,integer)",
  "list_import_legal_holds(uuid)",
  "open_data_import_plan(uuid,uuid,uuid,integer,text)",
  "record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)",
  "stage_data_import_rows(uuid,uuid,integer,integer,jsonb)",
];

export const pendingDataToolsWrappers = new Set(
  pendingDataTools.map(
    (signature) => `public.${signature.slice(0, signature.indexOf("("))}`,
  ),
);

export const dataToolsTestSchema = (name: string) =>
  pendingDataToolsWrappers.has(`public.${name}`) ? "tenant_guard" : "public";

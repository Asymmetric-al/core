export const pendingDataTools = [
  "cancel_data_import_upload(uuid,uuid,uuid)",
  "confirm_data_import(uuid,uuid,uuid,integer,integer,boolean,jsonb,jsonb)",
  "confirm_data_import_file_encoding(uuid,uuid,uuid)",
  "count_data_import_people(uuid,uuid,jsonb)",
  "edit_import_problem_rows(uuid,uuid,uuid,uuid,integer,integer,text,jsonb)",
  "end_data_import(uuid,uuid,uuid,text)",
  "finish_data_import_plan(uuid,uuid,uuid,integer)",
  "finish_data_import_upload(uuid,uuid,uuid,text,text)",
  "list_import_legal_holds(uuid)",
  "list_imports_source_namespaces(uuid)",
  "open_data_import_plan(uuid,uuid,uuid,integer,text)",
  "place_import_legal_hold(uuid,uuid,text,uuid,text,date)",
  "read_data_import(uuid,uuid)",
  "read_data_import_file(uuid,uuid)",
  "read_data_import_first_rows(uuid,uuid,uuid,integer)",
  "read_data_import_header(uuid,uuid,uuid,integer,integer)",
  "read_data_import_outcomes(uuid,uuid,text,integer,integer)",
  "read_data_import_plan(uuid,uuid,integer)",
  "read_data_import_problems(uuid,uuid,integer,integer)",
  "read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)",
  "read_import_cell_edits(uuid,bigint,integer,integer)",
  "read_imports_source_namespace(uuid,uuid)",
  "read_imports_switches(uuid)",
  "record_data_import_columns(uuid,uuid,uuid,integer,integer,text,text,jsonb,boolean,uuid)",
  "record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)",
  "record_data_import_upload_part(uuid,uuid,uuid,bigint,bigint)",
  "register_imports_source_namespace(uuid,text,text,text)",
  "release_import_legal_hold(uuid,uuid,uuid,text)",
  "request_data_import_file_read(uuid,uuid,uuid,integer,uuid,integer,text,integer)",
  "request_data_import_plan(uuid,uuid,uuid,integer)",
  "stage_data_import_rows(uuid,uuid,integer,integer,jsonb)",
  "start_data_import(uuid,uuid,text)",
  "start_data_import_upload(uuid,uuid,uuid,integer,text,text,bigint,text,text)",
];

export const pendingDataToolsWrappers = new Set(
  pendingDataTools.map(
    (signature) => `public.${signature.slice(0, signature.indexOf("("))}`,
  ),
);

export const dataToolsTestSchema = (name: string) =>
  pendingDataToolsWrappers.has(`public.${name}`) ? "tenant_guard" : "public";

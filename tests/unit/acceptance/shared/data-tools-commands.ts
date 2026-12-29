export const pendingDataTools = ["list_import_legal_holds(uuid)"];

export const pendingDataToolsWrappers = new Set(
  pendingDataTools.map(
    (signature) => `public.${signature.slice(0, signature.indexOf("("))}`,
  ),
);

export const dataToolsTestSchema = (name: string) =>
  pendingDataToolsWrappers.has(`public.${name}`) ? "tenant_guard" : "public";

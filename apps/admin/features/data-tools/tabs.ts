import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";

export interface DataToolsTab {
  readonly label: string;
  readonly href: `/data-tools/${string}`;
}

export const IMPORTS_ADDRESS = "/data-tools/imports";

export const importAddress = (id: string) => `${IMPORTS_ADDRESS}/${id}`;

export const NEW_IMPORT_ADDRESS = `${IMPORTS_ADDRESS}/new`;

export const newImportAddress = (kind: string) =>
  `${NEW_IMPORT_ADDRESS}?${new URLSearchParams({ kind })}`;

export const SWITCH_ADDRESS = "/data-tools/switch";

export const DATA_TOOLS_TABS: readonly DataToolsTab[] = [
  { label: DATA_TOOLS_WORDS.imports, href: IMPORTS_ADDRESS },
  { label: DATA_TOOLS_WORDS.switch, href: SWITCH_ADDRESS },
  {
    label: DATA_TOOLS_WORDS.rememberedMappings,
    href: "/data-tools/remembered-mappings",
  },
];

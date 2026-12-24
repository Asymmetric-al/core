import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";

export interface DataToolsTab {
  readonly label: string;
  readonly href: `/data-tools/${string}`;
}

export const IMPORTS_ADDRESS = "/data-tools/imports";

export const NEW_IMPORT_ADDRESS = `${IMPORTS_ADDRESS}/new`;

export const DATA_TOOLS_TABS: readonly DataToolsTab[] = [
  { label: DATA_TOOLS_WORDS.imports, href: IMPORTS_ADDRESS },
  { label: DATA_TOOLS_WORDS.switch, href: "/data-tools/switch" },
  {
    label: DATA_TOOLS_WORDS.rememberedMappings,
    href: "/data-tools/remembered-mappings",
  },
];

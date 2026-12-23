import type { AccessPorts } from "@asym/api/admin/imports-migration/data-tools-access";
import type {
  AccessRequests,
  FindImport,
  ValuesProjection,
} from "@asym/api/admin/imports-migration/data-tools-area";
import type { DataToolsKey } from "@asym/api/admin/imports-migration/data-tools-levels";
import type { SwitchReader } from "@asym/api/admin/imports-migration/switch-state";
import type { ReactNode } from "react";

import type { DataToolsTab } from "./tabs";

export type ReadCookie = (name: string) => Promise<string | undefined>;

export type ReadValues = <Values>(
  need: DataToolsKey,
  read: () => Promise<Values>,
) => Promise<ValuesProjection<Values>>;

export interface AddedTab extends DataToolsTab {
  readonly render: (readValues: ReadValues) => Promise<ReactNode>;
}

export interface DataToolsBinding {
  readonly access: AccessPorts;
  readonly findImport: FindImport;
  readonly accessRequests: AccessRequests;
  readonly readSwitches?: SwitchReader;
  readonly beforeImportRead?: (importId: string) => Promise<void>;
  readonly addedTabs?: readonly AddedTab[];
}

export type BindDataTools = (
  readCookie: ReadCookie,
) => Promise<DataToolsBinding | null>;

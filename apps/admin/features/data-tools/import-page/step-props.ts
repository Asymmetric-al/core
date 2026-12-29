import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";

import type { ImportChange } from "./use-import-change";

export type Prepared = NonNullable<ImportAnswer["prepared"]>;

export type PreparedFile = NonNullable<Prepared["file"]>;

export interface StepProps {
  readonly view: ImportAnswer;
  readonly busy: boolean;
  readonly change: (change: ImportChange) => void;
}

export interface PreparedStepProps extends StepProps {
  readonly prepared: Prepared;
}

import { READING_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";

import { saveRowPick } from "./import-api";
import type { Mapping } from "./kept-step";
import { Notice } from "./parts";
import type { StepProps } from "./step-props";

export function ReadingChanged({
  view,
  busy,
  change,
  mapping,
  onFinish,
}: StepProps & {
  mapping: Mapping | null | undefined;
  onFinish: () => void;
}) {
  const { cannotConfirm: told, prepared, revision } = view;

  if (told === null) {
    return null;
  }

  const goBack = ({ headerRow, separator }: Mapping) => {
    change({
      same: `reading/${revision}`,
      carryOut: async (operationId) =>
        await saveRowPick(
          {
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: revision,
          },
          { headerRow, ...(separator !== null && { separator }) },
        ),
    });
  };

  return (
    <Notice title={told.happened} nextStep={told.nextStep}>
      {prepared === null || !mapping ? null : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onFinish}
          >
            {READING_WORDS.finish}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="multiline"
            aria-disabled={busy ? true : undefined}
            onClick={() => {
              if (!busy) {
                goBack(mapping);
              }
            }}
          >
            {READING_WORDS.back}
          </Button>
        </div>
      )}
    </Notice>
  );
}

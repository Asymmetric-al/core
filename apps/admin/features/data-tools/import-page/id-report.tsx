import {
  columnName,
  FILE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";

import { Notice } from "./parts";
import type { Prepared } from "./step-props";

type Report = NonNullable<Prepared["idReport"]>;

export function IdProblems({
  id,
  problems,
}: {
  id?: string;
  problems: Report[number]["problems"];
}) {
  return problems.length === 0 ? null : (
    <div id={id} className="flex flex-col gap-2">
      {problems.map(({ happened, nextStep }) => (
        <Notice key={happened} title={happened} nextStep={nextStep} />
      ))}
    </div>
  );
}

export function IdReport({
  report,
  workbook,
}: {
  report: Report;
  workbook: boolean;
}) {
  const title = workbook ? FILE_WORDS.workbookValues : FILE_WORDS.idsToRepair;

  return report.length === 0 ? null : (
    <section aria-label={title} className="flex flex-col gap-4 text-sm">
      <h4 className="font-medium">{title}</h4>
      {report.map(({ column, header, problems }) => (
        <div key={column} className="flex flex-col gap-2">
          <p className="wrap-anywhere">
            {header?.trim() || columnName(column)}
          </p>
          <IdProblems problems={problems} />
        </div>
      ))}
    </section>
  );
}

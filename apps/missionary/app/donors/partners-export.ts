import { CSV_RECORD_SEPARATOR, CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";

import type { Donor } from "./donor-types";

export interface PartnerExportColumn {
  fieldKey: string;
  header: string;
  value: (donor: Donor) => string;
}

export const PARTNER_EXPORT_COLUMNS: readonly PartnerExportColumn[] = [
  {
    fieldKey: "avatar_url",
    header: "Avatar URL",
    value: (donor) => donor.avatar_url ?? "",
  },
];

export function partnersHaveExportValues(donors: Donor[]): boolean {
  return donors.some((donor) =>
    PARTNER_EXPORT_COLUMNS.some((column) => column.value(donor) !== ""),
  );
}

export function partnersToCsv(donors: Donor[]): string {
  const lines = [
    PARTNER_EXPORT_COLUMNS.map((column) => csvSafeCell(column.header)).join(
      ",",
    ),
    ...donors.map((donor) =>
      PARTNER_EXPORT_COLUMNS.map((column) =>
        csvSafeCell(column.value(donor)),
      ).join(","),
    ),
  ];

  return `${lines.join(CSV_RECORD_SEPARATOR)}${CSV_RECORD_SEPARATOR}`;
}

export function partnersCsvFilename(now: Date = new Date()): string {
  const day = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

  return `partners-${day}.csv`;
}

export function downloadPartnersCsv(donors: Donor[]): void {
  const blob = new Blob([CSV_UTF8_BOM, partnersToCsv(donors)], {
    type: "text/csv;charset=utf-8",
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = partnersCsvFilename();
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

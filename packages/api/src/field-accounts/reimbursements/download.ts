import { isSameOriginDownload } from "@asym/auth/request-headers";
import { CSV_RECORD_SEPARATOR, CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";
import { NextResponse } from "next/server";
import { z } from "zod";

import { minorUnitsToDecimal } from "../../money";
import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "../responses";
import { createFieldAccountOperationsService } from "../service";

import type { ReimbursementPackage } from "./answer";

const COLUMNS = [
  "Package",
  "Legal entity",
  "Payee",
  "Person ID",
  "Amount",
  "Currency",
  "Expense day",
  "Expense ID",
] as const;

const packageScope = z.strictObject({ packageId: z.guid() });

function packageCsv(chosen: ReimbursementPackage) {
  const rows = chosen.items.map((item) => [
    String(chosen.number),
    chosen.legalEntityName,
    item.payee,
    item.payeeId,
    minorUnitsToDecimal(item.amountMinor, chosen.currency),
    chosen.currency.toUpperCase(),
    item.incurredOn,
    item.amountId,
  ]);

  return (
    CSV_UTF8_BOM +
    [COLUMNS, ...rows]
      .map(
        (cells) =>
          cells.map((cell) => csvSafeCell(cell)).join(",") +
          CSV_RECORD_SEPARATOR,
      )
      .join("")
  );
}

export const GET = withOperation(
  async ({ audit, auth, request, requestId, sessionClient }) => {
    if (!isSameOriginDownload(request)) {
      return refuse(
        403,
        "same_origin_required",
        "Open Reimbursements and download the package there.",
      );
    }

    const scope = packageScope.safeParse(scopeOf(request.nextUrl.searchParams));

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = scope.success
      ? await service.listReimbursementPackages(scope.data)
      : ({ outcome: "not_permitted_or_not_found" } as const);

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.reimbursement_packages.download",
        result.cause,
        "The package couldn’t be read. Try again.",
      );
    }

    if (result.outcome === "stale") {
      return refuse(
        409,
        "stale",
        "This package can’t be downloaded now. Refresh the page and try again.",
      );
    }

    const chosen =
      result.outcome === "found" ? result.answer.packages[0] : undefined;

    if (!chosen) {
      return notFound(
        "This package wasn’t found. Reload the page and try again.",
      );
    }

    try {
      await audit.logExport(
        "reimbursement_package_downloaded",
        "reimbursement_package",
        chosen.packageId,
        { items: chosen.items.length },
      );
    } catch (error) {
      return failed(
        "admin.field_accounts.reimbursement_packages.download",
        error,
        "The download couldn’t be recorded, so nothing was downloaded. Try again.",
      );
    }

    return new NextResponse(packageCsv(chosen), {
      headers: {
        ...NO_STORE,
        "Content-Disposition": `attachment; filename="reimbursement-package-${chosen.number}.csv"`,
        "Content-Type": "text/csv; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
  { capability: "expenses.reimburse", roleClasses: ["staff"] },
);

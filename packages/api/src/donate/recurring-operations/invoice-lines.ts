import type { RecurringInvoice } from "../recurring-contract";

export const INVOICE_LINE_PAGE_LIMIT = 100;

export type InvoiceLinePage = { has_more?: unknown; data?: unknown };

export async function withAllInvoiceLines<T extends RecurringInvoice>(
  invoice: T,
  listLines: (params: { limit: number }) => Promise<InvoiceLinePage>,
): Promise<T> {
  if (invoice.lines?.has_more !== true) {
    return invoice;
  }

  const page = await listLines({ limit: INVOICE_LINE_PAGE_LIMIT });

  if (page.has_more !== false || !Array.isArray(page.data)) {
    return invoice;
  }

  return {
    ...invoice,
    lines: { ...invoice.lines, has_more: false, data: page.data },
  };
}

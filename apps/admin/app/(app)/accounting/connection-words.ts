import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";
import type {
  AccountingConnection,
  ConnectResult,
  ConnectedCompany,
} from "@asym/api/admin/accounting/connection-answer";

export const NOT_ALLOWED =
  "Your active assignment can’t do this. Ask an administrator of this organization.";

export const PROVIDERS: Record<ConnectedCompany["provider"], string> = {
  quickbooks_online: "QuickBooks Online",
  xero: "Xero",
};

export const ENVIRONMENTS: Record<ConnectedCompany["environment"], string> = {
  production: "Live company",
  sandbox: "Test company, not your real books",
};

export function resultWords(
  result: ConnectResult,
  { candidate, connection }: AccountingConnection,
): { title: string; description: string } | null {
  if (
    (result === "review" || result === "unavailable") &&
    (candidate ?? connection)
  ) {
    return null;
  }

  if (result === "review") {
    return {
      title: "The sign-in isn’t waiting for you any more",
      description: "It ended or was replaced by a later one. Start again.",
    };
  }

  if (result === "unavailable") {
    return {
      title: "The sign-in isn’t confirmed",
      description:
        "We couldn’t finish the sign-in. No company was connected by it. Start again.",
    };
  }

  return {
    title: "The sign-in wasn’t used",
    description:
      result === "not_permitted_or_not_found"
        ? NOT_ALLOWED
        : CONNECTION_REFUSED[result],
  };
}

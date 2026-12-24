import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";
import type {
  AccountingConnection,
  ConnectResult,
  ConnectedCompany,
} from "@asym/api/admin/accounting/connection-answer";

import { NOT_ALLOWED } from "./books-words";
import type { BooksInAsym } from "./books-words";

export const PROVIDERS: Record<ConnectedCompany["provider"], string> = {
  quickbooks_online: "QuickBooks Online",
  xero: "Xero",
};

export const ENVIRONMENTS: Record<ConnectedCompany["environment"], string> = {
  production: "Live company",
  sandbox: "Test company, not your real books",
};

const NOT_USED = "The sign-in wasn’t used";

export const NOT_LOADED = "not_loaded";

export function resultWords(
  result: ConnectResult,
  answer: AccountingConnection | typeof NOT_LOADED,
  blockedBy: BooksInAsym | null = null,
): { title: string; description: string } | null {
  if (result === "review" || result === "unavailable") {
    if (answer !== NOT_LOADED && answer.connection) {
      return null;
    }

    if (blockedBy) {
      return {
        title: NOT_USED,
        description: CONNECTION_REFUSED[blockedBy],
      };
    }

    if (answer !== NOT_LOADED && answer.candidate) {
      return null;
    }
  }

  if (result === "review") {
    if (answer === NOT_LOADED) {
      return {
        title: "The company isn’t shown yet",
        description:
          "You signed in at QuickBooks, but this page couldn’t load the company for you to check. Refresh this page.",
      };
    }

    return answer.canConnect
      ? {
          title: "This sign-in is over",
          description: "It ended or was replaced by a later one. Start again.",
        }
      : null;
  }

  if (result === "unavailable") {
    const description =
      "We couldn’t finish the sign-in. No company was connected by it.";

    return {
      title: "The sign-in isn’t confirmed",
      description:
        answer === NOT_LOADED || answer.canConnect
          ? `${description} Start again.`
          : description,
    };
  }

  return {
    title: NOT_USED,
    description:
      result === "not_permitted_or_not_found"
        ? NOT_ALLOWED
        : CONNECTION_REFUSED[result],
  };
}

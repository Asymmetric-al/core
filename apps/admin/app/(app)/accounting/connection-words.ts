import {
  CONNECTION_REFUSED,
  connectionRefusedWords,
} from "@asym/api/admin/accounting/connection-answer";
import type {
  AccountingConnection,
  ConnectedCompany,
  ConnectionProvider,
} from "@asym/api/admin/accounting/connection-answer";

import { NOT_ALLOWED } from "./books-words";
import type { BooksInAsym } from "./books-words";
import type { ConnectReturn } from "./connection-api";

export const PROVIDERS: Record<ConnectionProvider, string> = {
  quickbooks_online: "QuickBooks Online",
  xero: "Xero",
};

export const EITHER_PROVIDER = Object.values(PROVIDERS).join(" or ");

interface ProviderWords {
  place: string;
  company: string;
  companies: string;
  how: string;
  startAgain: string;
  environments: Record<ConnectedCompany["environment"], string>;
}

export const PROVIDER_WORDS: Record<ConnectionProvider, ProviderWords> = {
  quickbooks_online: {
    place: "QuickBooks",
    company: "company",
    companies: "companies",
    how: "You sign in at QuickBooks and choose one company. Then you check it here before anything is connected.",
    startAgain: "Choose another company",
    environments: {
      production: "Live company",
      sandbox: "Test company, not your real books",
    },
  },
  xero: {
    place: "Xero",
    company: "organization",
    companies: "organizations",
    how: "You sign in at Xero and allow one organization. Then you check it here before anything is connected.",
    startAgain: "Start again in Xero",
    environments: {
      production: "Live organization",
      sandbox: "Demo company, not your real books",
    },
  },
};

export const EITHER_HOW =
  "Choose where this legal entity keeps its books. You sign in there, and then you check the company here before anything is connected.";

const NOT_USED = "The sign-in wasn’t used";

const IS_OVER = "This sign-in is over";

export const NOT_LOADED = "not_loaded";

export const mayHaveArrived = (result: ConnectReturn["result"]) =>
  result === "review" || result === "unavailable" || result === "replay";

export function resultWords(
  { result, provider }: ConnectReturn,
  answer: AccountingConnection | typeof NOT_LOADED,
  blockedBy: BooksInAsym | null = null,
): { title: string; description: string } | null {
  const { place, company } = PROVIDER_WORDS[provider];

  if (mayHaveArrived(result)) {
    if (
      answer !== NOT_LOADED &&
      answer.connection &&
      (result !== "unavailable" || answer.candidate || answer.choice)
    ) {
      return null;
    }

    if (blockedBy) {
      return {
        title: NOT_USED,
        description: CONNECTION_REFUSED[blockedBy],
      };
    }

    if (answer !== NOT_LOADED && (answer.candidate || answer.choice)) {
      return null;
    }
  }

  if (result === "review") {
    if (answer === NOT_LOADED) {
      return {
        title: "The sign-in isn’t shown yet",
        description: `You signed in at ${place}, but this page couldn’t load the ${company} for you to check. Refresh this page.`,
      };
    }

    return answer.canConnect
      ? {
          title: IS_OVER,
          description: "It ended or was replaced by a later one. Start again.",
        }
      : null;
  }

  if (result === "unavailable") {
    const description = `We couldn’t finish the sign-in. No ${company} was connected by it.`;

    return {
      title: "The sign-in isn’t confirmed",
      description:
        answer === NOT_LOADED || answer.canConnect
          ? `${description} Start again.`
          : description,
    };
  }

  return {
    title: result === "replay" ? IS_OVER : NOT_USED,
    description:
      result === "not_permitted_or_not_found"
        ? NOT_ALLOWED
        : connectionRefusedWords(provider, result),
  };
}

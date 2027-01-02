import {
  cleanup,
  configure,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { createHash } from "node:crypto";
import { vi } from "vitest";
import { z } from "zod";

import { GiftRules } from "../../../../../apps/admin/app/(app)/accounting/gift-rules";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  POLICY_EVENTS,
  POLICY_NOT_COVERED,
  policyChoicesSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  CostFund,
  PolicyChoices,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type { NativeChoices } from "../../../../../packages/api/src/admin/accounting/native-choices";

configure({ asyncUtilTimeout: 10_000 });

export const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";

export const WITHIN = "within_contribution_income";

export const SEPARATE = "separate_reduction_line";

export const START: PolicyChoices = { refunds: WITHIN, lostDisputes: WITHIN };

export const ACCEPTANCE = "We confirm these rules for our gifts.";

export const OTHER_QUESTIONS = "The questions have changed.";

export interface Stored {
  rulesVersion?: number;
  choices: PolicyChoices;
  reason: string | null;
}

export interface Server {
  start: PolicyChoices;
  proposed: PolicyChoices | null;
  words: string;
  newest: number;
  versions: Stored[];
  costFunds: CostFund[];
  readable: boolean;
  blocked: boolean;
  write: () => Response | null;
}

const commandSchema = z.strictObject({
  legalEntityId: z.string(),
  choices: policyChoicesSchema,
  expectedVersion: z.number(),
  contentSha256: z.string(),
  accepted: z.literal(true),
  reason: z.string().nullable(),
  commandId: z.uuid(),
});

export type GiftRuleCommand = z.infer<typeof commandSchema>;

const carried = ({
  processor_fee_fund: _former,
  ...asked
}: NativeChoices): NativeChoices => asked;

export function createGiftRulesHarness() {
  const server: Server = {
    start: START,
    proposed: null,
    words: ACCEPTANCE,
    newest: 2,
    versions: [],
    costFunds: [],
    readable: true,
    blocked: false,
    write: () => null,
  };

  const sent: GiftRuleCommand[] = [];

  const digestOf = (choices: PolicyChoices) =>
    createHash("sha256")
      .update(JSON.stringify([choices, server.words]))
      .digest("hex");

  const rules = (choices: PolicyChoices, rulesVersion = server.newest) => ({
    rulesVersion,
    choices,
    events: POLICY_EVENTS.map((event) => ({
      event,
      entry: { debit: "processor_clearing", credit: "contribution_income" },
    })),
    notCovered: POLICY_NOT_COVERED.filter(
      (name) => rulesVersion < 6 || name !== "open_dispute",
    ),
    acceptance: server.words,
    contentSha256: digestOf(choices),
  });

  function answer(search: URLSearchParams) {
    const nativeBooks: unknown = JSON.parse(
      search.get("nativeBooks") ?? "null",
    );

    const given = Object.fromEntries(search);

    if (server.blocked && search.size > 0) {
      return Response.json({
        state: "blocked",
        reason: "multi_entity_not_ready",
      });
    }

    const asked = policyChoicesSchema.safeParse(
      nativeBooks === null ? given : { ...given, nativeBooks },
    );

    if (
      search.size > 0 &&
      (nativeBooks === null) !== (server.start.nativeBooks === undefined)
    ) {
      return Response.json(
        { code: "choice_missing", error: OTHER_QUESTIONS },
        { status: 422 },
      );
    }

    const current = server.versions.at(-1);

    return Response.json({
      state: "found",
      setup: {
        legalEntityId: ENTITY,
        version: server.versions.length,
        proposed: rules(
          asked.success
            ? asked.data
            : (server.proposed ?? {
                ...server.start,
                ...current?.choices,
                nativeBooks:
                  server.start.nativeBooks &&
                  carried(
                    current?.choices.nativeBooks ?? server.start.nativeBooks,
                  ),
              }),
        ),
        versions: server.versions
          .map(({ choices, reason, rulesVersion }, index) => ({
            ...rules(choices, rulesVersion),
            version: index + 1,
            reason,
            effectiveFrom: `2026-12-2${index}T10:00:00Z`,
            confirmedByName: "Ada Finance",
          }))
          .toReversed(),
        costFunds: server.costFunds,
      },
    });
  }

  function store(body: GiftRuleCommand) {
    server.versions.push({ choices: body.choices, reason: body.reason });

    return Response.json({
      outcome: "applied",
      legalEntityId: ENTITY,
      version: server.versions.length,
      effectiveFrom: "2026-12-23T10:00:00Z",
    });
  }

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const address = new URL(url, "https://admin.example.test");

    if (address.pathname !== "/api/admin/accounting/policy") {
      throw new Error(`Unexpected request ${url}`);
    }

    if (init?.method === "POST") {
      const body = commandSchema.parse(JSON.parse(z.string().parse(init.body)));

      sent.push(body);

      return Promise.resolve(server.write() ?? store(body));
    }

    return Promise.resolve(
      server.readable
        ? answer(address.searchParams)
        : Response.json({ error: "No" }, { status: 503 }),
    );
  });

  const show = (canConfirm = true) =>
    render(
      <QueryClientProvider client={client}>
        <GiftRules canConfirm={canConfirm} />
      </QueryClientProvider>,
    );

  const end = () => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  };

  return { server, sent, client, digestOf, rules, show, end };
}

export type GiftRulesHarness = ReturnType<typeof createGiftRulesHarness>;

export type View = ReturnType<GiftRulesHarness["show"]>;

export const confirmButton = (view: View) =>
  view.findByRole("button", { name: "Confirm rules" });

export const choose = (view: View, group: RegExp, answerName: string) => {
  fireEvent.click(
    within(view.getByRole("radiogroup", { name: group })).getByRole("radio", {
      name: answerName,
    }),
  );
};

export const NATIVE: NativeChoices = {
  opening_restriction_evidence: "not_decided",
  shared_cash: "by_fund_balance",
  loans_between_funds: "each_authorized",
  donor_preference: "accepted_terms_decide",
  earlier_expense: "not_decided",
  gifts_held_as_agent: "not_decided",
  support_deficits_and_refunds: "not_decided",
  promise_discount_rate: "not_decided",
  wire_fee: "not_decided",
  partial_return: "not_decided",
  control_over_foreign_grants: "not_decided",
  operations_in_usd: "not_decided",
  field_and_partner_advances: "not_decided",
  foreign_items: "held_until_known_in_usd",
  foreign_activity_location: "not_decided",
  cash_definition: "accepted",
  liquidity_order: "not_decided",
  part_year_statements: "not_decided",
  year_end_exception: "none",
  uncorrected_differences_referral: "not_decided",
};

export const withNative: PolicyChoices = { ...START, nativeBooks: NATIVE };

export const accept = async (view: View) =>
  fireEvent.click(await view.findByRole("checkbox", { name: ACCEPTANCE }));

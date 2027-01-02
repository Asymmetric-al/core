import {
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MCProvider } from "@asym/lib/mission-control/context";
import type { ReactNode } from "react";
import { assert, vi } from "vitest";
import { z } from "zod";

import type { CountryRisk } from "../../../../../../packages/api/src/admin/worker-country-risk/contract";
import type { CountryRiskReview } from "../../../../../../apps/admin/features/mission-control/workers/country-risk-api";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

export const ASSIGNMENT = "00000000-0000-4000-8000-00000000c0c1";
export const PARTY = "00000000-0000-4000-8000-00000000d0d1";
export const TENANT = "00000000-0000-4000-8000-0000000000a1";
export const REVIEW = "00000000-0000-4000-8000-00000000e0e1";
export const RISK = "/api/admin/worker-country-risk";

export const NOTICE =
  "Forward exposure removed. Previously sent emails, issued receipts, and past exports are **not** retracted by this action.";

export const NOT_RECALLED =
  "Emails already sent, receipts already issued and exports already completed cannot be recalled.";

export type Sent = { method: string; path: string; body: unknown };

type Reply = { status: number; body: unknown };

export function workerOf(overrides: Partial<Worker> = {}): Worker {
  return {
    assignmentId: ASSIGNMENT,
    partyId: PARTY,
    displayName: "Worker Kestrel",
    publicAlias: "Kite",
    securityLevel: "restricted",
    securityLevelSource: "manual",
    doNotPublish: false,
    hasLegalIdentity: true,
    hasLogin: true,
    createdAt: "2026-11-26T00:00:00+00:00",
    ...overrides,
  };
}

export function riskOf(overrides: Partial<CountryRisk> = {}): CountryRisk {
  return {
    version: 3,
    countries: [
      {
        country_code: "NO",
        level: "restricted",
        own_level: "restricted",
        adopted_level: null,
        version: 2,
        source_ref: "Board decision",
        effective_at: "2026-12-01T00:00:00+00:00",
      },
    ],
    seeds: [],
    workers_without_country: 2,
    workers_in_unlisted_countries: 1,
    reviews: { count: 0, open: [] },
    ...overrides,
  };
}

export function reviewOf(
  overrides: Partial<CountryRiskReview> = {},
): CountryRiskReview {
  return {
    id: REVIEW,
    party_id: PARTY,
    kind: "country_lowered",
    country_level: "sensitive",
    worker_level: "restricted",
    do_not_publish: false,
    opened_at: "2026-12-20T00:00:00+00:00",
    ...overrides,
  };
}

const nothing = () => undefined;

export function server() {
  const state = {
    worker: workerOf(),
    risk: { status: 200, body: riskOf() } as Reply,
    sent: [] as Sent[],
    riskReads: 0,
    answer: (_sent: Sent): Reply | Promise<Reply> => ({
      status: 500,
      body: null,
    }),
  };

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    if (method !== "GET" && !url.endsWith("/restrict/preview")) {
      const sentBody: unknown = JSON.parse(z.string().parse(init?.body));
      const sent: Sent = { method, path: url, body: sentBody };

      state.sent.push(sent);
      const { status, body } = await state.answer(sent);

      return Response.json(body, { status });
    }

    if (url === RISK) {
      state.riskReads += 1;

      return Response.json(state.risk.body, { status: state.risk.status });
    }

    if (url === "/api/auth/session") {
      return Response.json({ user: null });
    }

    if (url.endsWith("/preview") || url.endsWith("/withdrawn-pages")) {
      return Response.json({ count: 0, pages: [] });
    }

    if (url.endsWith("/alias-warnings")) {
      return Response.json({ warnings: [] });
    }

    if (url.endsWith("/fund-names")) {
      return Response.json({ funds: [] });
    }

    if (url.endsWith("/legal-entities")) {
      return Response.json({
        legalEntities: [{ id: TENANT, name: "Entity One" }],
      });
    }

    return Response.json(
      url === "/api/admin/workers"
        ? { workers: [state.worker] }
        : { worker: state.worker },
    );
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = nothing;
      unobserve = nothing;
      disconnect = nothing;
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: nothing,
    removeEventListener: nothing,
  }));

  return state;
}

export function show(
  page: ReactNode,
  capabilities = ["safety.restrict_publication"],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const view = render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{ role: "staff", user: null, tenant: null, capabilities }}
      >
        <PathParamsContext value={{ assignmentId: ASSIGNMENT }}>
          <SearchParamsContext value={new URLSearchParams()}>
            {page}
          </SearchParamsContext>
        </PathParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );

  return { ...view, client };
}

export async function openDialog(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));

  return await screen.findByRole("dialog");
}

export function type(dialog: HTMLElement, label: string, value: string) {
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
}

export function press(dialog: HTMLElement, name: string) {
  const button = within(dialog).getByRole("button", { name });
  assert.instanceOf(button, HTMLButtonElement);
  fireEvent.click(button);
}

export async function pick(dialog: HTMLElement, label: string, option: string) {
  fireEvent.click(within(dialog).getByRole("combobox", { name: label }));

  const search = await screen.findByRole("combobox", {
    name: `Search ${label}`,
  });

  fireEvent.change(search, { target: { value: option } });
  fireEvent.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => assert.isNull(screen.queryByRole("listbox")));
}

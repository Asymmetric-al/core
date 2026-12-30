import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, expect, vi } from "vitest";
import { z } from "zod";

import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { StaffProofPrompt } from "../../../../../apps/admin/app/staff-proof-prompt";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

import type { workerListEnvelopeSchema } from "@asym/api/admin/workers/envelopes";
import type {
  SupportPerson,
  SupportPersonSaved,
} from "@asym/api/field-accounts/answer";

type Association = SupportPerson["associations"][number];

type ListedWorker = z.input<typeof workerListEnvelopeSchema>["workers"][number];

const DOORWAY = "/api/admin/field-accounts";
export const LIST = `${DOORWAY}/support-assignments`;
export const PEOPLE = `${DOORWAY}/people`;
export const WORKERS = "/api/admin/workers";
const PASSWORD = "/api/admin/staff-session/password";
export const VIEW = ["field_accounts.view", "field_accounts.view_assignments"];
const MANAGE = [...VIEW, "field_accounts.manage_people"];
export const ASSOCIATED = "Associated with this support balance";
export const MAY_USE = "Can use the Support Workspace";
export const NO_ACCESS = "No workspace access";
export const BETWEEN = "2026-12-23T10:10:00Z";
export const LAST_LINE = "No balance moves. No closed history changes.";

export const UNCHANGED =
  "Responsibilities and notification preferences stay the same.";

export const PROHIBITED =
  /\b(available|wallet|paid|payable|ready|synced|exported|reconciled|guaranteed|your money|phase|zero|0\.00|invit\w*)\b|\$|field_accounts|not_started|no_login/iu;

export const EAST = "a1111111-1111-4111-8111-111111111111";
const WEST = "a2222222-2222-4222-8222-222222222222";

export const id = (digit: number) =>
  `c${String(digit).repeat(7)}-${String(digit).repeat(4)}-4${String(digit).repeat(3)}-8${String(digit).repeat(3)}-${String(digit).repeat(12)}`;

const assignment = (supportAssignmentId: string, label: string) => ({
  supportAssignmentId,
  label,
  legalEntity: { id: "e1", name: "Quiet Org Inc." },
  fieldAccounts: [
    { fieldAccountId: `${supportAssignmentId}-1`, currency: "usd" },
  ],
  createdAt: "2026-12-20T08:30:00Z",
});

export const person = (
  digit: number,
  name: string,
  more: Partial<Pick<SupportPerson, "associations" | "access">> = {},
) => ({
  personId: id(digit),
  workerId: id(digit + 3),
  name,
  associations: [],
  access: [],
  ...more,
});

export const takesPart = (more: Partial<Association> = {}) => ({
  associations: [
    {
      participantId: id(9),
      startsAt: "2026-12-21T09:00:00Z",
      endsAt: null,
      reason: null,
      ...more,
    },
  ],
});

export const mayUse = {
  access: [
    {
      membershipId: id(8),
      grantVersion: id(7),
      grantedAt: "2026-12-22T09:00:00Z",
    },
  ],
};

export const peoplePage = (people: object[] = [], hasMore = false) => ({
  people,
  hasMore,
  observedAt: "2026-12-23T10:05:00Z",
});

export const worker = (
  digit: number,
  displayName: string,
  more: Partial<ListedWorker> = {},
) => ({
  assignmentId: id(digit + 3),
  partyId: id(digit),
  displayName,
  publicAlias: null,
  securityLevel: "standard",
  securityLevelSource: "manual",
  doNotPublish: false,
  hasLegalIdentity: null,
  hasLogin: true,
  createdAt: "2026-12-01T09:00:00Z",
  ...more,
});

export const saved = (more: Partial<SupportPersonSaved> = {}) => ({
  outcome: "applied",
  association: "unchanged",
  access: "unchanged",
  accessProblem: null,
  ...more,
});

export const says = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

const sentSchema = z.looseObject({
  action: z.string(),
  commandId: z.string(),
});

type View = ReturnType<typeof render>;

export const opener = (label: string) => `People & access for ${label}`;

export async function openPeople(view: View, label = "East field") {
  fireEvent.click(await view.findByRole("button", { name: opener(label) }));

  return within(await view.findByRole("region", { name: opener(label) }));
}

type Panel = Awaited<ReturnType<typeof openPeople>>;

export const press = (panel: Panel, name: string) =>
  fireEvent.click(panel.getByRole("button", { name }));

export async function openMissionaries(view: View) {
  const picker = await view.findByRole("combobox", { name: "Missionary" });

  await waitFor(() =>
    expect(picker.textContent).toContain("Choose a missionary"),
  );
  fireEvent.click(picker);
}

export async function pick(view: View, name: string) {
  await openMissionaries(view);
  fireEvent.click(await view.findByRole("option", { name: new RegExp(name) }));
}

export const askForIdentity = () =>
  Promise.resolve(
    Response.json(
      {
        code: "FRESH_PROOF_REQUIRED",
        error: "Confirm your identity to continue.",
      },
      { status: 403, headers: { "x-asym-fresh-proof": "password" } },
    ),
  );

export const tick = (panel: Panel, name: string) =>
  fireEvent.click(panel.getByRole("checkbox", { name }));

export function descriptionOf(control: HTMLElement) {
  return (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map(
      (name) =>
        document.querySelector(`#${CSS.escape(name)}`)?.textContent ?? "",
    )
    .join(" ");
}

export function problemOf(control: HTMLElement) {
  return control.getAttribute("aria-invalid") === "true"
    ? descriptionOf(control)
    : null;
}

export async function openAdd(view: View) {
  const panel = await openPeople(view);
  await panel.findByText("Nobody has been added yet");
  press(panel, "Add a person");
  await panel.findByRole("form", { name: "Add a person" });

  return panel;
}

interface Responses {
  people: (query: URLSearchParams) => Promise<Response>;
  workers: () => Promise<Response>;
  save: () => Promise<Response>;
  assignments: () => Promise<Response>;
}

export function createPeoplePage() {
  const api: Responses = {
    people: () => says(peoplePage()),
    workers: () =>
      says({ workers: [worker(1, "Avery Stone"), worker(2, "Blake Reed")] }),
    save: () => says(saved({ association: "started" })),
    assignments: () =>
      says({
        legalEntities: [],
        supportAssignments: [
          assignment(EAST, "East field"),
          assignment(WEST, "West field"),
        ],
        hasMore: false,
        observedAt: "2026-12-23T10:05:00Z",
      }),
  };

  const sent: z.infer<typeof sentSchema>[] = [];
  const asked: string[] = [];

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  function dispose() {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }

  function answerTo(url: string) {
    if (url.startsWith(PEOPLE)) {
      return api.people(new URL(url, "http://local.test").searchParams);
    }

    if (url.startsWith(WORKERS)) {
      return api.workers();
    }

    return url.startsWith(LIST)
      ? api.assignments()
      : says({
          state: "found",
          doorway: {
            status: "not_started",
            legalEntity: { id: "e1", name: "Quiet Org Inc." },
            observedAt: "2026-12-23T10:05:00Z",
          },
        });
  }

  function show(capabilities = MANAGE) {
    const user = { id: "staff", email: "staff@example.test" };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/auth/session") {
        return Response.json({ user });
      }

      if (url === PASSWORD) {
        return Response.json({ ok: true });
      }

      asked.push(url);

      if (init?.method === "POST") {
        sent.push(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

        return await api.save();
      }

      return await answerTo(url);
    });

    return render(
      <QueryClientProvider client={client}>
        <MCProvider
          initialState={createMCBootstrapState({
            userId: user.id,
            tenantId: "11111111-1111-4111-8111-111111111111",
            email: user.email,
            role: "finance",
            capabilities,
          })}
        >
          <FieldAccountsPage />
          <StaffProofPrompt />
        </MCProvider>
      </QueryClientProvider>,
    );
  }

  async function readMissionariesAgain() {
    await act(async () => {
      await client.refetchQueries({ queryKey: ["admin", "workers"] });
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });
  }

  async function refuseAsAssociated(panel: Panel) {
    const error =
      "This person already has an association in that time. End it first, or start the new one after it ends.";

    api.save = () => says({ code: "already_associated", error }, 409);
    api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    press(panel, "Save");
    await panel.findByRole("listitem");
    await waitFor(() => expect(panel.getByText("Save")).toBeTruthy());
  }

  async function openEnd(association: Partial<Association>, name: string) {
    api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart(association))]));
    const view = show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, `${name} of Avery Stone`);

    return within(
      await panel.findByRole("form", { name: `${name} of Avery Stone` }),
    );
  }

  async function openTimedForm(action: string) {
    api.people = () =>
      says(
        peoplePage([
          person(2, "Blake Reed", takesPart()),
          person(3, "Casey Smith"),
        ]),
      );
    const view = show();
    const panel = await openPeople(view);
    await panel.findByRole("button", { name: "Associate Casey Smith" });
    const ending = action === "End association";

    if (action === "Save") {
      press(panel, "Add a person");
      await pick(view, "Avery Stone");
      tick(panel, ASSOCIATED);
    } else if (ending) {
      press(panel, "End association of Blake Reed");
      fireEvent.click(panel.getByRole("radio", { name: "Recorded in error" }));
    } else {
      press(panel, "Associate Casey Smith");
    }

    const field = panel.getByLabelText(ending ? "Ends" : "Starts");
    assert(field instanceof HTMLInputElement);

    return { panel, field, ending };
  }

  return {
    api,
    asked,
    client,
    sent,
    dispose,
    show,
    openEnd,
    openTimedForm,
    readMissionariesAgain,
    refuseAsAssociated,
  };
}

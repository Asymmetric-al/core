// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useState } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  InviteMissionaryFields,
  InviteMissionarySubmit,
} from "../../../../../../apps/admin/app/(app)/settings/teams/invite-missionary-fields";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";
import { WorkersDirectory } from "../../../../../../apps/admin/features/mission-control/workers/workers-directory";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";

configure({ asyncUtilTimeout: 10_000 });

const KESTREL = "00000000-0000-4000-8000-00000000c0c1";
const HERON = "00000000-0000-4000-8000-00000000c0c2";
const ORGANIZATION = "00000000-0000-4000-8000-0000000000f1";
const SAFETY = "safety.restrict_publication";

const WORKERS = "/api/admin/workers";
const ALIASES = "/api/admin/workers/alias-warnings";
const FUNDS = "/api/admin/workers/fund-names";
const ENTITIES = "/api/admin/workers/legal-entities";
const RECORD = `/api/admin/workers/${KESTREL}`;

const WORKERS_FAILED = "Workers could not be loaded.";
const ALIASES_FAILED = "Public aliases could not be checked.";
const FUNDS_FAILED = "Fund names could not be checked.";
const WORKERS_STALE = "Couldn’t refresh the workers";
const ALIASES_STALE = "Couldn’t check the public aliases again";
const FUNDS_STALE = "Couldn’t check the fund names again";
const NO_ALIAS = "No worker needs a different public alias.";

function worker(id: string, name: string, overrides: Partial<Worker> = {}) {
  return {
    assignmentId: id,
    partyId: "00000000-0000-4000-8000-00000000d0d1",
    displayName: name,
    publicAlias: null,
    securityLevel: "standard",
    securityLevelSource: "manual",
    doNotPublish: false,
    hasLegalIdentity: false,
    hasLogin: true,
    createdAt: "2026-11-26T00:00:00+00:00",
    ...overrides,
  } satisfies Worker;
}

const kestrel = worker(KESTREL, "Worker Kestrel", {
  securityLevelSource: "unreviewed_default",
});

const heron = worker(HERON, "Worker Heron");

type Answer = () => Response | Promise<Response>;

const refuse = (status: number) => () =>
  Response.json({ error: "Not available." }, { status });

const LOADED = {
  [WORKERS]: () => Response.json({ workers: [kestrel, heron] }),
  [ALIASES]: () =>
    Response.json({
      warnings: [{ assignmentId: KESTREL, sources: ["display_name"] }],
    }),
  [FUNDS]: () =>
    Response.json({
      funds: [
        {
          id: "00000000-0000-4000-8000-0000000000f2",
          name: "Wells",
          code: "WELLS",
          visibility: "listed",
          isActive: true,
          inName: true,
          inPublicNote: false,
          assignmentIds: [KESTREL],
        },
      ],
    }),
  [ENTITIES]: () =>
    Response.json({
      legalEntities: [
        { id: "00000000-0000-4000-8000-0000000000e1", name: "Give Hope US" },
        { id: "00000000-0000-4000-8000-0000000000e2", name: "Give Hope UK" },
      ],
    }),
  [RECORD]: () => Response.json({ worker: kestrel }),
} satisfies Record<string, Answer>;

let answers = new Map<string, Answer>();
let reads: string[] = [];

beforeEach(() => {
  getQueryClient().clear();
  answers = new Map(Object.entries(LOADED));
  reads = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/session") {
      return Response.json({ user: { id: "staff-user" } });
    }

    if (url.endsWith("/withdrawn-pages")) {
      return Response.json({ count: 0, pages: [] });
    }

    reads.push(url);
    const answer = answers.get(url);

    if (!answer) {
      throw new Error(`Unexpected request ${url}`);
    }

    return await answer();
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

function page(content: ReactNode, search: string, capabilities: string[]) {
  return (
    <QueryProvider>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff-user",
          email: "staff@example.test",
          tenantId: ORGANIZATION,
          role: "staff",
          capabilities,
          tenant: { id: ORGANIZATION, name: "Give Hope", slug: "give-hope" },
        })}
      >
        <PathParamsContext value={{ assignmentId: KESTREL }}>
          <SearchParamsContext value={new URLSearchParams(search)}>
            {content}
          </SearchParamsContext>
        </PathParamsContext>
      </MCProvider>
    </QueryProvider>
  );
}

function show(content: ReactNode, search = "", capabilities = [SAFETY]) {
  const view = render(page(content, search, capabilities));

  return {
    filterTo: (next: string) =>
      view.rerender(page(content, next, capabilities)),
  };
}

async function returnToWindow(...paths: string[]) {
  const countOf = (path: string) =>
    reads.filter((read) => read === path).length;

  const before = paths.map((path) => [path, countOf(path)] as const);

  await act(async () => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

  await waitFor(() => {
    for (const [path, count] of before) {
      expect(countOf(path)).toBeGreaterThan(count);
    }

    expect(getQueryClient().isFetching()).toBe(0);
  });
}

const row = (name: string) => screen.queryByRole("link", { name });

async function retryTwice(path: string, name = "Retry") {
  const answer = vi.fn(refuse(503)).mockImplementationOnce(refuse(403));
  answers.set(path, answer);
  const retry = screen.getByRole("button", { name });
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
  expect(answer).toHaveBeenCalledOnce();
}

const PASSING: [string, Answer][] = [
  ["a 500", refuse(500)],
  [
    "a lost connection",
    () => {
      throw new TypeError("Failed to fetch");
    },
  ],
  ["a 200 it cannot read", () => Response.json({ workers: "none" })],
  ["a 200 that is not JSON", () => new Response("<html></html>")],
];

describe("ISM-04: the workers' directory after a failed reread", () => {
  it.each([
    [WORKERS, "", WORKERS_FAILED],
    [ALIASES, "review=alias", ALIASES_FAILED],
    [FUNDS, "review=funds", FUNDS_FAILED],
  ])(
    "overlapping retries cannot cancel a refusal from %s",
    async (path, filter, failed) => {
      show(<WorkersDirectory />, filter);
      await screen.findByRole("link", { name: "Worker Kestrel" });
      answers.set(path, refuse(503));
      await returnToWindow(path);
      await retryTwice(path);
      await screen.findByText(failed);
      expect(row("Worker Kestrel")).toBeNull();
    },
  );

  it.each(PASSING)(
    "keeps the rows and the search after %s, says they may be out of date, and Retry reads them again",
    async (_name, failure) => {
      show(<WorkersDirectory />);
      await screen.findByRole("link", { name: "Worker Heron" });
      const search = screen.getByRole("textbox", { name: "Search workers" });
      fireEvent.change(search, { target: { value: "Heron" } });
      await waitFor(() => expect(row("Worker Kestrel")).toBeNull());

      answers.set(WORKERS, failure);
      await returnToWindow(WORKERS);

      expect(row("Worker Heron")).toBeTruthy();
      expect(row("Worker Kestrel")).toBeNull();
      expect(screen.getByDisplayValue("Heron")).toBe(search);
      expect(screen.queryByText(WORKERS_FAILED)).toBeNull();
      const notice = screen.getByText(WORKERS_STALE).closest("[role=alert]");
      expect(notice?.textContent).toMatch(/may be out of date/);

      answers.set(WORKERS, () =>
        Response.json({ workers: [worker(HERON, "Worker Heron Two")] }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByRole("link", { name: "Worker Heron Two" });
      expect(screen.queryByText(WORKERS_STALE)).toBeNull();
    },
  );

  it("shows only the error when the first load fails", async () => {
    answers.set(WORKERS, refuse(500));
    show(<WorkersDirectory />);
    await screen.findByText(WORKERS_FAILED);
    expect(screen.queryByText(WORKERS_STALE)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it.each([401, 403])(
    "withdraws the rows on a %i, and a later 500 does not bring them back",
    async (status) => {
      show(<WorkersDirectory />);
      await screen.findByRole("link", { name: "Worker Heron" });

      answers.set(WORKERS, refuse(status));
      await returnToWindow(WORKERS);
      expect(screen.getByText(WORKERS_FAILED)).toBeTruthy();
      expect(row("Worker Heron")).toBeNull();

      answers.set(WORKERS, refuse(500));
      await returnToWindow(WORKERS);
      expect(screen.getByText(WORKERS_FAILED)).toBeTruthy();
      expect(screen.queryByText(WORKERS_STALE)).toBeNull();
      expect(row("Worker Heron")).toBeNull();
    },
  );

  it("applies a newly chosen filter to the kept rows", async () => {
    const view = show(<WorkersDirectory />);
    await screen.findByRole("link", { name: "Worker Heron" });
    answers.set(WORKERS, refuse(500));
    await returnToWindow(WORKERS);

    view.filterTo("review=unreviewed");
    expect(row("Worker Kestrel")).toBeTruthy();
    expect(row("Worker Heron")).toBeNull();
    expect(screen.getByText(WORKERS_STALE)).toBeTruthy();
  });

  it("does not claim that no worker matches from rows it could not refresh", async () => {
    answers.set(WORKERS, () => Response.json({ workers: [] }));
    show(<WorkersDirectory />);
    await screen.findByText("No workers yet.");
    answers.set(WORKERS, refuse(500));
    await returnToWindow(WORKERS);
    expect(screen.getByText(WORKERS_STALE)).toBeTruthy();
    expect(screen.queryByText("No workers yet.")).toBeNull();
  });
});

describe("ISM-04: the directory's alias and fund checks after a failed reread", () => {
  it.each([
    ["alias", ALIASES, ALIASES_STALE, ALIASES_FAILED],
    ["funds", FUNDS, FUNDS_STALE, FUNDS_FAILED],
  ])(
    "keeps the %s view on a 500 and withdraws it on a 403, with the directory left alone",
    async (view, path, stale, failed) => {
      const directory = show(<WorkersDirectory />, `review=${view}`);
      await screen.findByRole("link", { name: "Worker Kestrel" });
      expect(row("Worker Heron")).toBeNull();

      answers.set(path, refuse(500));
      await returnToWindow(path);
      expect(row("Worker Kestrel")).toBeTruthy();
      expect(screen.getByText(stale)).toBeTruthy();
      expect(screen.queryByText(failed)).toBeNull();

      answers.set(path, refuse(403));
      await returnToWindow(path);
      expect(screen.getByText(failed)).toBeTruthy();
      expect(row("Worker Kestrel")).toBeNull();

      directory.filterTo("");
      expect(row("Worker Kestrel")).toBeTruthy();
      expect(row("Worker Heron")).toBeTruthy();
      expect(screen.queryByText(WORKERS_FAILED)).toBeNull();
    },
  );

  it("keeps the count of aliases to change beside the notice on a 500, and drops it on a 403", async () => {
    show(<WorkersDirectory />);
    await screen.findByText("1 public alias to change");
    answers.set(ALIASES, refuse(500));
    await returnToWindow(ALIASES);
    expect(screen.getByText("1 public alias to change")).toBeTruthy();
    expect(screen.getByText(ALIASES_STALE)).toBeTruthy();

    answers.set(ALIASES, refuse(403));
    await returnToWindow(ALIASES);
    expect(screen.queryByText("1 public alias to change")).toBeNull();
    expect(screen.getByText(ALIASES_FAILED)).toBeTruthy();
  });

  it("never says that no alias needs a change when the check could not be repeated", async () => {
    answers.set(ALIASES, () => Response.json({ warnings: [] }));
    show(<WorkersDirectory />, "review=alias");
    await screen.findByText(NO_ALIAS);
    answers.set(ALIASES, refuse(500));
    await returnToWindow(ALIASES);
    expect(screen.queryByText(NO_ALIAS)).toBeNull();
    expect(screen.getByText(ALIASES_STALE)).toBeTruthy();
  });

  it("reads neither check without the safety capability", async () => {
    show(<WorkersDirectory />, "review=alias", []);
    await screen.findByRole("link", { name: "Worker Heron" });
    await returnToWindow(WORKERS);
    expect(reads).not.toContain(ALIASES);
    expect(reads).not.toContain(FUNDS);
  });
});

describe("ISM-04: a worker's record after a failed reread", () => {
  it("overlapping retries cannot cancel a refusal of the worker", async () => {
    show(<WorkerRecord />);
    const heading = { name: "Worker Kestrel" };
    await screen.findByRole("heading", heading);
    answers.set(RECORD, refuse(503));
    await returnToWindow(RECORD);
    await retryTwice(RECORD, "Try again");
    await waitFor(() =>
      expect(screen.queryByRole("heading", heading)).toBeNull(),
    );
  });

  it("overlapping retries cannot cancel an alias refusal on the record", async () => {
    show(<WorkerRecord />);
    const heading = { name: "Worker Kestrel" };
    await screen.findByRole("heading", heading);
    answers.set(ALIASES, refuse(503));
    await returnToWindow(ALIASES);
    await retryTwice(ALIASES);
    await screen.findByText(ALIASES_FAILED);
    expect(screen.getByRole("heading", heading)).toBeTruthy();
  });

  it.each([401, 403, 404, 410])(
    "keeps the worker on a 500 but withdraws the record on a %i until a successful read",
    async (status) => {
      const heading = { name: "Worker Kestrel" };

      show(<WorkerRecord />);
      await screen.findByRole("heading", heading);

      answers.set(RECORD, refuse(500));
      await returnToWindow(RECORD);
      expect(screen.getByRole("heading", heading)).toBeTruthy();
      expect(
        screen.getByText("This worker could not be read again."),
      ).toBeTruthy();

      answers.set(RECORD, refuse(status));
      await returnToWindow(RECORD);
      expect(screen.queryByRole("heading", heading)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Restrict Worker Kestrel" }),
      ).toBeNull();

      answers.set(RECORD, refuse(500));
      await returnToWindow(RECORD);
      expect(screen.getByText(WORKERS_FAILED)).toBeTruthy();
      expect(screen.queryByRole("heading", heading)).toBeNull();

      answers.set(RECORD, LOADED[RECORD]);
      await returnToWindow(RECORD);
      expect(screen.getByRole("heading", heading)).toBeTruthy();
    },
  );
});

describe("ISM-04: the alias notice on a worker's record after a failed reread", () => {
  const WARNING = "Public alias to change";

  it("keeps the warning on a 500, and withdraws it but not the worker on a 403", async () => {
    show(<WorkerRecord />);
    await screen.findByText(WARNING);

    answers.set(ALIASES, refuse(500));
    await returnToWindow(ALIASES);
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(screen.getByText(ALIASES_STALE)).toBeTruthy();
    expect(screen.queryByText(ALIASES_FAILED)).toBeNull();

    answers.set(ALIASES, refuse(403));
    await returnToWindow(ALIASES);
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.getByText(ALIASES_FAILED)).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Worker Kestrel" }),
    ).toBeTruthy();
  });

  it("still says the check failed for a worker who had no warning", async () => {
    answers.set(ALIASES, () => Response.json({ warnings: [] }));
    show(<WorkerRecord />);
    await screen.findByRole("button", { name: "Restrict Worker Kestrel" });
    answers.set(ALIASES, refuse(500));
    await returnToWindow(ALIASES);
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.getByText(ALIASES_STALE)).toBeTruthy();
  });
});

describe("ISM-04: the worker selected for an invitation in Teams", () => {
  const picker = { name: "Worker record" };
  const submit = { name: "Create invitation" };
  const retryTitle = "Refresh the workers before creating an invitation";

  function Invitation({ onSubmit }: { onSubmit: () => void }) {
    const [assignmentId, setAssignmentId] = useState<string | null>(null);

    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <InviteMissionaryFields
          assignmentId={assignmentId}
          onAssignmentIdChange={setAssignmentId}
          disabled={false}
        />
        <InviteMissionarySubmit disabled={false}>
          Create invitation
        </InviteMissionarySubmit>
      </form>
    );
  }

  it("keeps a selection through a temporary failure and waits for a fresh list before sending", async () => {
    const workers = [{ ...kestrel, hasLogin: false }];
    const loaded = () => Response.json({ workers });
    getQueryClient().setQueryData(["admin", "workers"], workers);
    answers.set(WORKERS, loaded);
    const sent = vi.fn<() => void>();
    show(<Invitation onSubmit={sent} />);
    await waitFor(() => expect(reads).toContain(WORKERS));
    await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
    await screen.findByText("Choose a worker");
    fireEvent.click(screen.getByRole("combobox", picker));
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("option", { name: /Worker Kestrel/ }),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", picker).textContent).toContain(
        "Worker Kestrel",
      ),
    );
    expect(sent).not.toHaveBeenCalled();

    answers.set(WORKERS, refuse(503));
    await returnToWindow(WORKERS);
    expect(screen.getByText(retryTitle)).toBeTruthy();
    expect(screen.getByRole("combobox", picker).textContent).toContain(
      "Worker Kestrel",
    );
    expect(screen.getByRole("button", submit).hasAttribute("disabled")).toBe(
      true,
    );

    answers.set(WORKERS, loaded);
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.getAttribute("type")).toBe("button");
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(retryTitle)).toBeNull());
    expect(sent).not.toHaveBeenCalled();
    expect(screen.getByRole("button", submit).hasAttribute("disabled")).toBe(
      false,
    );
    expect(screen.getByRole("combobox", picker).textContent).toContain(
      "Worker Kestrel",
    );

    answers.set(WORKERS, refuse(403));
    await returnToWindow(WORKERS);
    expect(screen.getByText(WORKERS_FAILED)).toBeTruthy();
    expect(screen.queryByRole("combobox", picker)).toBeNull();
    expect(screen.queryByRole("button", submit)).toBeNull();

    answers.set(WORKERS, refuse(503));
    await returnToWindow(WORKERS);
    expect(screen.getByText(WORKERS_FAILED)).toBeTruthy();
    expect(screen.queryByText("Worker Kestrel")).toBeNull();
  });

  it("overlapping retries cannot cancel a refusal in the invitation form", async () => {
    const workers = [{ ...kestrel, hasLogin: false }];
    getQueryClient().setQueryData(["admin", "workers"], workers);
    answers.set(WORKERS, refuse(503));
    const sent = vi.fn<() => void>();
    show(<Invitation onSubmit={sent} />);
    await screen.findByText(retryTitle);
    await retryTwice(WORKERS);
    await screen.findByText(WORKERS_FAILED);
    expect(screen.queryByRole("combobox", picker)).toBeNull();
    expect(screen.queryByRole("button", submit)).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("avoids claiming there are no eligible workers after a failed refresh", async () => {
    show(<Invitation onSubmit={vi.fn<() => void>()} />);
    await screen.findByText("Open Workers");
    answers.set(WORKERS, refuse(503));
    await returnToWindow(WORKERS);
    expect(screen.getByText(retryTitle)).toBeTruthy();
    expect(screen.queryByText("Open Workers")).toBeNull();
    expect(screen.queryByRole("button", submit)).toBeNull();
    expect(screen.queryByRole("combobox", picker)).toBeNull();
  });
});

describe("issue 2835 item 1: the legal entity chosen in Add worker", () => {
  it.each([500, 403])(
    "is held back while a reread fails with %i, and is still chosen once the list loads again",
    async (status) => {
      show(<WorkersDirectory />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Add worker" }),
      );
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.change(dialog.getByLabelText("Display name"), {
        target: { value: "Worker Wren" },
      });
      fireEvent.click(
        await dialog.findByRole("radio", { name: "Give Hope UK" }),
      );

      answers.set(ENTITIES, refuse(status));
      await returnToWindow(ENTITIES);
      expect(
        dialog.queryByRole("radiogroup", { name: "Legal entity" }),
      ).toBeNull();
      expect(dialog.getByDisplayValue("Worker Wren")).toBeTruthy();

      answers.set(ENTITIES, LOADED[ENTITIES]);
      fireEvent.click(
        dialog.getByRole("button", { name: "Load the legal entities again" }),
      );

      const chosen = await dialog.findByRole("radio", {
        name: "Give Hope UK",
      });

      expect(chosen.getAttribute("aria-checked")).toBe("true");
      expect(dialog.getByDisplayValue("Worker Wren")).toBeTruthy();
    },
  );
});

describe("ISM-04: another organization's workers", () => {
  it("never stand in for a failed first load in this organization", async () => {
    const { DocumentScopeProvider } =
      await import("@asym/database/document-scope");

    getQueryClient().setQueryData(["admin", "workers"], [heron]);
    window.history.replaceState(null, "", "/give-hope/workers");
    answers.set(WORKERS, refuse(500));
    show(
      <DocumentScopeProvider
        scope={{
          tenantId: ORGANIZATION,
          assignmentId: "00000000-0000-4000-8000-0000000000a1",
          userId: "staff-user",
          addressPrefix: "/give-hope",
        }}
      >
        <WorkersDirectory />
      </DocumentScopeProvider>,
    );
    await screen.findByText(WORKERS_FAILED);
    expect(row("Worker Heron")).toBeNull();
    expect(screen.queryByText(WORKERS_STALE)).toBeNull();
  });
});

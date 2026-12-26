// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { createDefaultEveModelPolicy } from "../../../../../packages/api/src/eve/model-policy";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type {
  EveModelPolicyAdminView,
  EveModelPolicyRecord,
} from "../../../../../packages/api/src/eve/model-policy/types";
import type { ComponentType } from "react";

let EveModelPolicyPanel: ComponentType;

const activePolicy: EveModelPolicyRecord = {
  id: "policy-1",
  policy: createDefaultEveModelPolicy(),
  policyHash: "policy-hash",
  createdAt: "2026-09-23T00:00:00.000Z",
  createdByProfileId: "profile-1",
  evalStatus: "passed",
  status: "active",
  version: 1,
};

const view: EveModelPolicyAdminView = {
  activePolicy,
  budgetOverrides: [],
  canManage: true,
  policies: [activePolicy],
};

beforeAll(async () => {
  const module =
    await import("../../../../../apps/admin/app/(app)/settings/eve/model-policy-panel");

  EveModelPolicyPanel = module.EveModelPolicyPanel;
});

beforeEach(() => getQueryClient().clear());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

function requestUrl(input: RequestInfo | URL) {
  return input instanceof Request ? input.url : input.toString();
}

function renderPanel() {
  return render(
    <QueryProvider>
      <EveModelPolicyPanel />
    </QueryProvider>,
  );
}

function response(data: EveModelPolicyAdminView) {
  return { ok: true, json: async () => ({ ...data, requestId: "request-1" }) };
}

describe("Eve model-policy scope control", () => {
  it("keeps policy anchors during a pending read", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    renderPanel();

    for (const section of [
      "eve-model-policy",
      "eve-eval-health",
      "eve-subagents",
    ]) {
      expect(document.querySelector(`[id="${section}"]`)).not.toBeNull();
    }
  });

  it("keeps anchors and retries a failed policy read", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ error: "Policy unavailable" }),
      })
      .mockResolvedValue(response(view));

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    await screen.findByText("Could not load Eve model policy");

    for (const section of [
      "eve-model-policy",
      "eve-eval-health",
      "eve-subagents",
    ]) {
      expect(document.querySelector(`[id="${section}"]`)).not.toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(/Active policy v1/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("confirms the selected subagent scope in the bounded override payload", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => response(view),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    const scope = await screen.findByRole("combobox", { name: /Scope type/ });
    expect(scope.textContent).toContain("Role");
    fireEvent.click(scope);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("option", { name: "Subagent" }), {
      pointerType: "mouse",
    });
    fireEvent.click(screen.getByRole("option", { name: "Subagent" }));
    await waitFor(() => expect(document.activeElement).toBe(scope));
    fireEvent.change(screen.getByLabelText("Scope identifier"), {
      target: { value: "reviewer" },
    });
    fireEvent.change(screen.getByLabelText("Additional spend (USD)"), {
      target: { value: "12.34" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Bounded review allowance" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Review emergency override" }),
    );
    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
    expect(
      screen.getByText(/This applies only to subagent reviewer/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm bounded override" }),
    );
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "PATCH",
      );

      const body = patch?.[1]?.body;

      expect(JSON.parse(z.string().parse(body))).toMatchObject({
        action: "override_budget",
        policyId: "policy-1",
        scopeType: "subagent",
        scopeId: "reviewer",
        reason: "Bounded review allowance",
        additionalRequests: 10,
        additionalUsdMicros: 12_340_000,
      });
    });
  });

  it("does not expose scope editing without management permission", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ ...view, canManage: false })),
    );
    renderPanel();
    await expect(screen.findByText("Read only")).resolves.toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Scope type/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Review emergency override" }),
    ).toBeNull();
  });
});

describe("Eve emergency override form", () => {
  it("reports missing scope and reason on the fields instead of a disabled review", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(view)),
    );
    renderPanel();
    const scopeId = await screen.findByLabelText("Scope identifier");
    fireEvent.change(scopeId, { target: { value: " " } });

    const review = screen.getByRole("button", {
      name: "Review emergency override",
    });

    expect(review.hasAttribute("disabled")).toBe(false);
    expect(review.getAttribute("type")).toBe("submit");

    fireEvent.click(review);

    const reason = screen.getByLabelText("Reason");
    await waitFor(() => expect(document.activeElement).toBe(scopeId));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    for (const [field, message] of [
      [scopeId, "Enter a scope identifier."],
      [reason, "Enter a reason."],
    ] as const) {
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(
        document.querySelector(
          `[id="${field.getAttribute("aria-describedby") ?? ""}"]`,
        )?.textContent,
      ).toBe(message);
    }
  });

  it("opens the confirmation with Enter from a filled field and returns focus on cancel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(view)),
    );
    renderPanel();
    const reason = await screen.findByLabelText("Reason");
    fireEvent.change(reason, { target: { value: "Bounded review allowance" } });
    reason.focus();
    fireEvent.submit(reason);

    await expect(screen.findByRole("alertdialog")).resolves.toBeTruthy();
    expect(screen.getByText(/This applies only to role agent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });
});

describe("Eve model-policy catalog window (ISM-49)", () => {
  const listedVersions = () =>
    screen.getAllByText(/^Policy v\d+$/).map(({ textContent }) => textContent);

  it("keeps Roll back on an active policy older than the catalog window", async () => {
    const olderActive: EveModelPolicyRecord = {
      ...activePolicy,
      id: "policy-active-old",
      previousPolicyId: "policy-before",
      version: 2,
    };

    const newerDrafts = Array.from(
      { length: 30 },
      (_, index): EveModelPolicyRecord => ({
        ...activePolicy,
        id: `policy-draft-${index}`,
        evalStatus: "not_evaluated",
        status: "draft",
        version: 32 - index,
      }),
    );

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        response({ ...view, activePolicy: olderActive, policies: newerDrafts }),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    await screen.findByText("Active policy v2 is eval-passed");

    const rollBack = screen.getByRole("button", {
      name: "Roll back: Policy v2",
    });

    expect(listedVersions()).toHaveLength(31);
    expect(listedVersions().at(-1)).toBe("Policy v2");

    fireEvent.click(rollBack);
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm rollback" }),
    );
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "PATCH",
      );

      expect(JSON.parse(z.string().parse(patch?.[1]?.body))).toEqual({
        action: "rollback",
        expectedActivePolicyId: "policy-active-old",
      });
    });
  });

  it("lists an active policy inside the window once, in its own place", async () => {
    const newerDraft: EveModelPolicyRecord = {
      ...activePolicy,
      id: "policy-draft",
      evalStatus: "not_evaluated",
      status: "draft",
      version: 3,
    };

    const active: EveModelPolicyRecord = {
      ...activePolicy,
      id: "policy-active",
      previousPolicyId: "policy-retired",
      version: 2,
    };

    const retired: EveModelPolicyRecord = {
      ...activePolicy,
      id: "policy-retired",
      status: "retired",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          ...view,
          activePolicy: { ...active },
          policies: [newerDraft, active, retired],
        }),
      ),
    );
    renderPanel();

    await expect(
      screen.findAllByRole("button", { name: "Roll back: Policy v2" }),
    ).resolves.toHaveLength(1);
    expect(listedVersions()).toEqual(["Policy v3", "Policy v2", "Policy v1"]);
  });

  it("keeps the empty message when no policy is active or drafted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({ ...view, activePolicy: undefined, policies: [] }),
      ),
    );
    renderPanel();

    await expect(
      screen.findByText("No model-policy versions have been drafted."),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Roll back/ })).toBeNull();
  });

  const draftOf = (version: number): EveModelPolicyRecord => ({
    ...activePolicy,
    id: `policy-v${version}`,
    evalStatus: "not_evaluated",
    status: "draft",
    version,
  });

  const newerDrafts = Array.from({ length: 30 }, (_, index) =>
    draftOf(33 - index),
  );

  const catalog = {
    ...view,
    nextBeforeVersion: 4,
    policies: newerDrafts,
  };

  const showOlder = () =>
    screen.findByRole("button", { name: "Show older versions" });

  const olderReads = (
    calls: [input: RequestInfo | URL, init?: RequestInit][],
    cursor: number,
  ) =>
    calls.filter(([input]) =>
      requestUrl(input).endsWith(`?beforeVersion=${cursor}`),
    );

  const patchedBody = (
    calls: [input: RequestInfo | URL, init?: RequestInit][],
  ) => {
    const patch = calls.find(([, init]) => init?.method === "PATCH");

    return z
      .strictObject({
        action: z.string(),
        expectedActivePolicyId: z.string().optional(),
        policyId: z.string(),
      })
      .parse(JSON.parse(z.string().parse(patch?.[1]?.body)));
  };

  it("offers no older versions when the catalog holds them all", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(view)),
    );
    renderPanel();

    await expect(screen.findByText("Policy v1")).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Show older versions" }),
    ).toBeNull();
  });

  it("pages to an older eval-passed version and activates that same version", async () => {
    const olderPassed: EveModelPolicyRecord = {
      ...draftOf(2),
      evalStatus: "passed",
      status: "evaluated",
    };

    let activated = false;

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          activated = true;

          return Response.json({
            ...catalog,
            activePolicy: { ...olderPassed, status: "active" },
            mutation: { action: "activate" },
            requestId: "request-3",
          });
        }

        if (requestUrl(input).endsWith("?beforeVersion=4")) {
          return Response.json({
            nextBeforeVersion: 3,
            policies: [draftOf(3)],
            requestId: "request-2",
          });
        }

        if (requestUrl(input).endsWith("?beforeVersion=3")) {
          return Response.json({
            policies: [
              activated ? { ...olderPassed, status: "active" } : olderPassed,
              activated ? { ...activePolicy, status: "retired" } : activePolicy,
            ],
            requestId: "request-2",
          });
        }

        return response(catalog);
      },
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v3")).resolves.toBeTruthy();
    fireEvent.click(await showOlder());
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Activate eval-passed policy: Policy v2",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm activation" }),
    );
    await waitFor(() =>
      expect(patchedBody(fetchMock.mock.calls)).toEqual({
        action: "activate",
        expectedActivePolicyId: "policy-1",
        policyId: "policy-v2",
      }),
    );
    await expect(
      screen.findByText("Active policy v2 is eval-passed"),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Show older versions" }),
    ).toBeNull();
    await waitFor(() => {
      expect(olderReads(fetchMock.mock.calls, 4)).toHaveLength(2);
      expect(olderReads(fetchMock.mock.calls, 3)).toHaveLength(2);
    });
  });

  it("evaluates an older draft and shows its new state", async () => {
    let evaluated = false;

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          evaluated = true;

          return Response.json({
            ...catalog,
            mutation: { action: "evaluate" },
            requestId: "request-3",
          });
        }

        if (requestUrl(input).endsWith("?beforeVersion=4")) {
          return Response.json({
            policies: [
              evaluated
                ? { ...draftOf(2), evalStatus: "passed", status: "evaluated" }
                : draftOf(2),
            ],
            requestId: "request-2",
          });
        }

        return response(catalog);
      },
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(await showOlder());
    fireEvent.click(
      await screen.findByRole("button", { name: "Run policy eval: Policy v2" }),
    );
    await expect(
      screen.findByRole("button", {
        name: "Activate eval-passed policy: Policy v2",
      }),
    ).resolves.toBeTruthy();
    expect(patchedBody(fetchMock.mock.calls)).toEqual({
      action: "evaluate",
      policyId: "policy-v2",
    });
  });

  it("can retry a failed first page of older versions", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (!requestUrl(input).endsWith("?beforeVersion=4")) {
          return response(catalog);
        }

        return olderReads(fetchMock.mock.calls, 4).length === 1
          ? Response.json({ error: "temporarily unavailable" }, { status: 503 })
          : Response.json({ policies: [draftOf(2)], requestId: "retry" });
      },
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    fireEvent.click(await showOlder());
    await expect(
      screen.findByText("Could not load older versions"),
    ).resolves.toBeTruthy();
    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v2")).resolves.toBeTruthy();
    expect(olderReads(fetchMock.mock.calls, 4)).toHaveLength(2);
    expect(screen.queryByText("Could not load older versions")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show older versions" }),
    ).toBeNull();
  });

  it("can read older versions again when they fail to refresh after an update", async () => {
    let evaluated = false;

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          evaluated = true;

          return Response.json({
            ...catalog,
            mutation: { action: "evaluate" },
            requestId: "request-3",
          });
        }

        if (!requestUrl(input).endsWith("?beforeVersion=4")) {
          return response(catalog);
        }

        if (olderReads(fetchMock.mock.calls, 4).length === 2) {
          return Response.json(
            { error: "temporarily unavailable" },
            { status: 503 },
          );
        }

        return Response.json({
          policies: [
            evaluated
              ? { ...draftOf(2), evalStatus: "passed", status: "evaluated" }
              : draftOf(2),
          ],
          requestId: "request-2",
        });
      },
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    fireEvent.click(await showOlder());
    fireEvent.click(
      await screen.findByRole("button", { name: "Run policy eval: Policy v2" }),
    );
    await expect(
      screen.findByText("Could not load older versions"),
    ).resolves.toBeTruthy();
    fireEvent.click(await showOlder());
    await expect(
      screen.findByRole("button", {
        name: "Activate eval-passed policy: Policy v2",
      }),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Could not load older versions")).toBeNull();
  });

  it("moves an older active policy to its own place, once and still active, when its page loads", async () => {
    const olderActive: EveModelPolicyRecord = {
      ...draftOf(2),
      evalStatus: "passed",
      previousPolicyId: "policy-v1",
      status: "active",
    };

    const reportedErrors = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) =>
        requestUrl(input).endsWith("?beforeVersion=4")
          ? Response.json({
              policies: [
                draftOf(3),
                { ...olderActive, status: "evaluated" },
                draftOf(1),
              ],
              requestId: "request-2",
            })
          : response({ ...catalog, activePolicy: olderActive }),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    const older = await showOlder();
    expect(listedVersions()).toHaveLength(31);
    expect(listedVersions().at(-1)).toBe("Policy v2");

    fireEvent.click(older);
    await expect(screen.findByText("Policy v1")).resolves.toBeTruthy();
    expect(listedVersions()).toHaveLength(33);
    expect(listedVersions().slice(-3)).toEqual([
      "Policy v3",
      "Policy v2",
      "Policy v1",
    ]);
    expect(
      screen.getAllByRole("button", { name: "Roll back: Policy v2" }),
    ).toHaveLength(1);
    expect(reportedErrors).not.toHaveBeenCalled();
    reportedErrors.mockRestore();
  });

  const passedOf = (version: number): EveModelPolicyRecord => ({
    ...draftOf(version),
    evalStatus: "passed",
    status: "evaluated",
  });

  const olderPage = (
    policies: EveModelPolicyRecord[],
    nextBeforeVersion?: number,
  ) => Response.json({ nextBeforeVersion, policies, requestId: "older" });

  const refused = (status: number) =>
    Response.json({ error: "Refused for this test" }, { status });

  const evaluatedAnswer = () =>
    Response.json({
      ...catalog,
      mutation: { action: "evaluate" },
      requestId: "write",
    });

  function stubRoute(route: {
    readCatalog?: () => Response;
    readOlder: (cursor: number, read: number) => Promise<Response> | Response;
    write?: () => Response;
  }) {
    const reads: number[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method !== undefined && init.method !== "GET") {
          return route.write?.() ?? refused(500);
        }

        const cursor = /\?beforeVersion=(\d+)$/.exec(requestUrl(input))?.[1];

        if (cursor === undefined) {
          return (
            route.readCatalog?.() ??
            Response.json({ ...catalog, requestId: "catalog" })
          );
        }

        reads.push(Number(cursor));

        return await route.readOlder(
          Number(cursor),
          reads.filter((read) => read === Number(cursor)).length,
        );
      }),
    );

    return reads;
  }

  const pollCatalog = () =>
    act(() =>
      getQueryClient().refetchQueries({
        exact: true,
        queryKey: ["admin", "eve", "model-policy"],
      }),
    );

  const evaluateV2 = async () => {
    fireEvent.click(
      await screen.findByRole("button", { name: "Run policy eval: Policy v2" }),
    );
  };

  const activateV2 = () =>
    screen.findByRole("button", {
      name: "Activate eval-passed policy: Policy v2",
    });

  it("still refreshes older versions after a failed catalog read removed the list", async () => {
    let failing = false;
    let evaluated = false;

    stubRoute({
      readCatalog: () =>
        failing
          ? refused(403)
          : Response.json({ ...catalog, requestId: "catalog" }),
      readOlder: () => olderPage([evaluated ? passedOf(2) : draftOf(2)]),
      write: () => {
        evaluated = true;

        return evaluatedAnswer();
      },
    });
    renderPanel();
    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v2")).resolves.toBeTruthy();

    failing = true;
    await pollCatalog();
    await expect(
      screen.findByText("Could not load Eve model policy"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Policy v2")).toBeNull();

    failing = false;
    await pollCatalog();
    await evaluateV2();
    await expect(activateV2()).resolves.toBeTruthy();
  });

  it("refreshes older versions that come back from the cache when the cursor returns", async () => {
    let cursor = 4;
    let evaluated = false;

    stubRoute({
      readCatalog: () =>
        Response.json({
          ...catalog,
          nextBeforeVersion: cursor,
          requestId: "catalog",
        }),
      readOlder: () => olderPage([evaluated ? passedOf(2) : draftOf(2)]),
      write: () => {
        evaluated = true;

        return evaluatedAnswer();
      },
    });

    const first = renderPanel();
    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v2")).resolves.toBeTruthy();
    first.unmount();

    cursor = 5;
    getQueryClient().setQueryData(["admin", "eve", "model-policy"], {
      ...catalog,
      nextBeforeVersion: 5,
      requestId: "catalog",
    });
    renderPanel();
    await expect(showOlder()).resolves.toBeTruthy();
    expect(screen.queryByText("Policy v2")).toBeNull();

    cursor = 4;
    await pollCatalog();
    await evaluateV2();
    await expect(activateV2()).resolves.toBeTruthy();
  });

  it("keeps the version a new draft pushes out of the catalog", async () => {
    const reads = stubRoute({
      readOlder: (cursor) =>
        olderPage(cursor === 5 ? [draftOf(4), draftOf(3)] : [draftOf(3)]),
      write: () =>
        Response.json(
          {
            ...catalog,
            mutation: { action: "draft", policyId: "policy-v34" },
            nextBeforeVersion: 5,
            policies: [draftOf(34), ...newerDrafts.slice(0, -1)],
            requestId: "write",
          },
          { status: 201 },
        ),
    });

    renderPanel();
    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v3")).resolves.toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit policy JSON" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Create immutable draft" }),
    );
    await expect(screen.findByText("Policy v34")).resolves.toBeTruthy();
    await waitFor(() =>
      expect(listedVersions().slice(0, 32)).toEqual(
        Array.from({ length: 32 }, (_, index) => `Policy v${34 - index}`),
      ),
    );
    expect(reads.at(-1)).toBe(5);
  });

  it("clears an older version's active state when another version becomes active", async () => {
    const wasActive: EveModelPolicyRecord = {
      ...passedOf(2),
      previousPolicyId: "policy-v1",
      status: "active",
    };

    const nowActive: EveModelPolicyRecord = {
      ...passedOf(33),
      previousPolicyId: "policy-v2",
      status: "active",
    };

    const refresh = Promise.withResolvers<Response>();
    let replaced = false;

    const reads = stubRoute({
      readCatalog: () =>
        Response.json({
          ...catalog,
          activePolicy: replaced ? nowActive : wasActive,
          policies: replaced
            ? [nowActive, ...newerDrafts.slice(1)]
            : newerDrafts,
          requestId: "catalog",
        }),
      readOlder: (_cursor, read) =>
        read === 1 ? olderPage([draftOf(3), wasActive]) : refresh.promise,
    });

    renderPanel();
    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v3")).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Roll back: Policy v2" }),
    ).toBeTruthy();

    replaced = true;
    await pollCatalog();
    await expect(
      screen.findByRole("button", { name: "Roll back: Policy v33" }),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Roll back: Policy v2" }),
    ).toBeNull();
    await waitFor(() => expect(reads).toEqual([4, 4]));

    refresh.resolve(
      olderPage([draftOf(3), { ...wasActive, status: "retired" }]),
    );
    await waitFor(() =>
      expect(
        screen.getByText("Policy v2").closest("li")?.textContent,
      ).toContain("retired"),
    );
  });

  it("refuses an older page that ignored the cursor, then reads it again", async () => {
    stubRoute({
      readOlder: (_cursor, read) =>
        read === 1
          ? Response.json({ ...catalog, requestId: "older" })
          : olderPage([draftOf(3)]),
    });
    renderPanel();
    fireEvent.click(await showOlder());
    await expect(
      screen.findByText("Could not load older versions"),
    ).resolves.toBeTruthy();
    expect(listedVersions().filter((name) => name === "Policy v33")).toEqual([
      "Policy v33",
    ]);
    fireEvent.click(await showOlder());
    await expect(screen.findByText("Policy v3")).resolves.toBeTruthy();
    expect(screen.queryByText("Could not load older versions")).toBeNull();
  });

  it("reads the shown pages again, not the next one, after their refresh failed", async () => {
    let evaluated = false;

    const reads = stubRoute({
      readOlder: (_cursor, read) =>
        read === 2
          ? refused(503)
          : olderPage([evaluated ? passedOf(2) : draftOf(2)], 2),
      write: () => {
        evaluated = true;

        return evaluatedAnswer();
      },
    });

    renderPanel();
    fireEvent.click(await showOlder());
    await evaluateV2();
    await expect(
      screen.findByText("Could not load older versions"),
    ).resolves.toBeTruthy();
    fireEvent.click(await showOlder());
    await expect(activateV2()).resolves.toBeTruthy();
    expect(reads).toEqual([4, 4, 4]);
  });

  it("reads older versions again after a refused update", async () => {
    let evaluated = false;

    const reads = stubRoute({
      readOlder: () => olderPage([evaluated ? passedOf(2) : draftOf(2)]),
      write: () => {
        evaluated = true;

        return refused(409);
      },
    });

    renderPanel();
    fireEvent.click(await showOlder());
    await evaluateV2();
    await expect(activateV2()).resolves.toBeTruthy();
    expect(reads).toEqual([4, 4]);
  });

  it("keeps Show older versions disabled while a page loads", async () => {
    const page = Promise.withResolvers<Response>();
    const reads = stubRoute({ readOlder: () => page.promise });

    renderPanel();
    fireEvent.click(await showOlder());
    await waitFor(() => expect(reads).toEqual([4]));

    const button = await showOlder();
    await waitFor(() =>
      expect(button.getAttribute("aria-disabled")).toBe("true"),
    );
    fireEvent.click(button);
    page.resolve(olderPage([draftOf(3)], 3));
    await expect(screen.findByText("Policy v3")).resolves.toBeTruthy();
    expect(reads).toEqual([4]);
    await waitFor(async () =>
      expect((await showOlder()).getAttribute("aria-disabled")).not.toBe(
        "true",
      ),
    );
  });
});

describe("AL-3339 Unit 5: Eve model policy keeps the form mounted on a failed read", () => {
  it("keeps the active policy visible and focus inside the form on a 503 poll", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);

        if (init?.method !== undefined && init.method !== "GET") {
          return Response.json({ error: "unexpected write" }, { status: 500 });
        }

        if (url.includes("?beforeVersion=")) {
          return Response.json({ policies: [], requestId: "older" });
        }

        calls += 1;

        if (calls === 1) {
          return Response.json({ ...view, requestId: "catalog-1" });
        }

        return Response.json(
          { error: "temporarily unavailable" },
          {
            status: 503,
          },
        );
      }),
    );

    renderPanel();
    await screen.findByText(/Active policy v1/);

    const scope = screen.getByRole("combobox", { name: /Scope type/ });
    scope.focus();

    await act(() =>
      getQueryClient().refetchQueries({
        exact: true,
        queryKey: ["admin", "eve", "model-policy"],
      }),
    );

    await waitFor(() => expect(calls).toBe(2));
    expect(screen.getByText(/Active policy v1/)).toBeTruthy();
    expect(document.activeElement).toBe(scope);
  });

  it("removes the panel when a background read is refused with 403", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);

        if (init?.method !== undefined && init.method !== "GET") {
          return Response.json({ error: "unexpected write" }, { status: 500 });
        }

        if (url.includes("?beforeVersion=")) {
          return Response.json({ policies: [], requestId: "older" });
        }

        calls += 1;

        if (calls === 1) {
          return Response.json({ ...view, requestId: "catalog-1" });
        }

        return Response.json({ error: "forbidden" }, { status: 403 });
      }),
    );

    renderPanel();
    await screen.findByText(/Active policy v1/);

    await act(() =>
      getQueryClient().refetchQueries({
        exact: true,
        queryKey: ["admin", "eve", "model-policy"],
      }),
    );

    await waitFor(() => expect(calls).toBe(2));
    await screen.findByText("Could not load Eve model policy");
    expect(screen.queryByText(/Active policy v1/)).toBeNull();
  });

  it("does not re-scroll to #eve-model-policy after a recovered poll", async () => {
    window.history.replaceState(null, "", "/#eve-model-policy");
    const scroll = vi.fn();

    const originalScrollDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );

    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value(this: Element) {
        scroll(this.id);
      },
    });

    const frames: FrameRequestCallback[] = [];

    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((frame: FrameRequestCallback) => {
        frames.push(frame);

        return frames.length;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    let calls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);

        if (init?.method !== undefined && init.method !== "GET") {
          return Response.json({ error: "unexpected write" }, { status: 500 });
        }

        if (url.includes("?beforeVersion=")) {
          return Response.json({ policies: [], requestId: "older" });
        }

        calls += 1;

        if (calls === 2) {
          return Response.json(
            { error: "temporarily unavailable" },
            { status: 503 },
          );
        }

        return Response.json({ ...view, requestId: `catalog-${calls}` });
      }),
    );

    try {
      renderPanel();
      await screen.findByText(/Active policy v1/);

      const runAllFrames = () => {
        const pending = frames.splice(0);

        for (const frame of pending) {
          frame(0);
        }
      };

      runAllFrames();

      const loadScrolls = scroll.mock.calls.filter(
        ([id]) => id === "eve-model-policy",
      ).length;

      expect(loadScrolls).toBeGreaterThanOrEqual(1);

      await act(() =>
        getQueryClient().refetchQueries({
          exact: true,
          queryKey: ["admin", "eve", "model-policy"],
        }),
      );
      await waitFor(() => expect(calls).toBe(2));
      await act(() =>
        getQueryClient().refetchQueries({
          exact: true,
          queryKey: ["admin", "eve", "model-policy"],
        }),
      );
      await waitFor(() => expect(calls).toBe(3));

      runAllFrames();

      const totalScrolls = scroll.mock.calls.filter(
        ([id]) => id === "eve-model-policy",
      ).length;

      expect(totalScrolls).toBe(loadScrolls);
    } finally {
      if (originalScrollDescriptor) {
        Object.defineProperty(
          Element.prototype,
          "scrollIntoView",
          originalScrollDescriptor,
        );
      } else {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }

      window.history.replaceState(null, "", "/");
    }
  });
});

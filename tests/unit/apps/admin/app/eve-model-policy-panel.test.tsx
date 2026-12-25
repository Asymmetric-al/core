// @vitest-environment jsdom

import {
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

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH") {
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
            policies: [olderPassed, { ...activePolicy, status: "retired" }],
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
});

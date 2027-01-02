// @vitest-environment jsdom
import type {
  IdentityAccess,
  SensitiveReads,
} from "@asym/api/admin/worker-clearance/contract";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import SecurityPage from "../../../../../apps/admin/app/(app)/settings/security/page-client";

type Queue = NonNullable<IdentityAccess["queue"]>;

type Entry = Queue["requests"][number];

type Read = SensitiveReads["reads"][number];

const ACCESS = "/api/admin/worker-clearance/access";
const AUDIT = "/api/admin/worker-clearance/audit";

const id = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;

const REQUEST = id(1);
const GRANT = id(2);
const EMERGENCY = id(3);
const ASSIGNMENT = id(40);
const PARTY = id(41);
const STAFF = id(42);

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: REQUEST,
    party_id: PARTY,
    assignment_id: ASSIGNMENT,
    worker_label: "Worker Kestrel",
    user_id: STAFF,
    person_name: "Robin Requester",
    own: false,
    grant_type: "requested",
    reason: "Arrange a visa",
    requested_days: 2,
    requested_at: "2026-12-20T08:00:00Z",
    granted_at: null,
    expires_at: null,
    ended_at: null,
    live: false,
    reads: 0,
    ...overrides,
  };
}

const grant = (overrides: Partial<Entry> = {}) =>
  entry({
    id: GRANT,
    reason: "Renew insurance",
    granted_at: "2026-12-21T08:00:00Z",
    live: true,
    reads: 4,
    ...overrides,
  });

const emergency = (overrides: Partial<Entry> = {}) =>
  entry({
    id: EMERGENCY,
    grant_type: "break_glass",
    reason: "Medical evacuation under way",
    requested_days: null,
    granted_at: "2026-12-22T08:00:00Z",
    expires_at: "2026-12-23T08:00:00Z",
    reads: 2,
    ...overrides,
  });

function read(value: number, overrides: Partial<Read> = {}): Read {
  return {
    id: id(value),
    read_at: `2026-12-22T09:00:${String(value % 60).padStart(2, "0")}.123456+00:00`,
    user_id: STAFF,
    person_name: "Robin Requester",
    party_id: PARTY,
    action: "view",
    access_basis: "break_glass",
    grant_id: EMERGENCY,
    reason: `Reason ${value}`,
    origin: "mission_control",
    ...overrides,
  };
}

let clearance: boolean;
let queue: Omit<Queue, "counts">;
let counts: Partial<Queue["counts"]>;
let accessFails: boolean;
let accessReads: string[];
let auditReads: URLSearchParams[];
let audit: (query: URLSearchParams) => Response;
let writes: { method: string; path: string; body: unknown }[];
let write: (path: string) => Response | Promise<Response>;

function without(grantId: string) {
  const keep = (item: Entry) => item.id !== grantId;

  queue = {
    requests: queue.requests.filter(keep),
    live: queue.live.filter(keep),
    reviews: queue.reviews.filter(keep),
  };
}

beforeEach(() => {
  clearance = true;
  queue = { requests: [], live: [], reviews: [] };
  counts = {};
  accessFails = false;
  accessReads = [];
  auditReads = [];
  writes = [];
  audit = () => Response.json({ has_more: false, reads: [] });
  write = (path) => {
    without(path.split("/").at(5) ?? "");

    return Response.json({ changed: true });
  };

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const [path = "", query = ""] = url.split("?");

    if (url === "/api/auth/session") {
      return Response.json({ user: { id: STAFF, email: "a@example.test" } });
    }

    if (method !== "GET") {
      writes.push({
        method,
        path,
        body:
          init?.body === undefined
            ? null
            : JSON.parse(z.string().parse(init.body)),
      });

      return await write(path);
    }

    if (path === ACCESS) {
      accessReads.push(url);

      return accessFails
        ? new Response("", { status: 500 })
        : Response.json({
            clearance,
            own: [],
            queue: clearance
              ? {
                  ...queue,
                  counts: {
                    requests: queue.requests.length,
                    live: queue.live.length,
                    reviews: queue.reviews.length,
                    ...counts,
                  },
                }
              : null,
          });
    }

    assert.equal(path, AUDIT);
    const search = new URLSearchParams(query);
    auditReads.push(search);

    return audit(search);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show({ role = "member_care", canManageMembers = false } = {}) {
  render(
    <MCProvider
      initialState={{
        ...createMCBootstrapState({
          userId: STAFF,
          tenantId: id(50),
          email: "a@example.test",
          role,
          capabilities: ["admin.dashboard.access"],
        }),
        canManageMembers,
      }}
    >
      <SecurityPage />
    </MCProvider>,
  );
}

const section = async (name: RegExp) =>
  within(await screen.findByRole("region", { name }));

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

const disabled = (element: HTMLElement) =>
  element.matches(":disabled") ||
  element.getAttribute("aria-disabled") === "true";

test("someone with clearance who can't manage members finds an expired emergency without naming a worker, and reviews it after its two reads", async () => {
  queue.reviews = [emergency()];
  audit = (query) =>
    Response.json({
      has_more: false,
      reads:
        query.get("grantId") === EMERGENCY
          ? [
              read(2, { reason: "Gave the hospital a passport name" }),
              read(1, { reason: "Booked the evacuation flight" }),
            ]
          : [],
    });
  show();

  const reviews = await section(/^Emergency reviews \(1\)/);

  expect(accessReads).toEqual([ACCESS]);
  expect(reviews.getByText("Medical evacuation under way")).toBeTruthy();
  expect(
    reviews.getByRole("link", { name: "Worker Kestrel" }).getAttribute("href"),
  ).toBe(`/workers/${ASSIGNMENT}`);

  fireEvent.click(reviews.getByRole("button", { name: "Show 2 reads" }));
  await reviews.findByText("Gave the hospital a passport name");
  expect(reviews.getByText("Booked the evacuation flight")).toBeTruthy();
  expect(
    [
      ...reviews.getByRole("list", { name: "Reads" }).querySelectorAll("time"),
    ].map((time) => time.dateTime),
  ).toEqual([read(2).read_at, read(1).read_at]);
  expect(auditReads.at(-1)?.toString()).toBe(
    `category=security&grantId=${EMERGENCY}`,
  );

  fireEvent.change(reviews.getByLabelText("Review note"), {
    target: { value: "Both reads match the evacuation" },
  });
  fireEvent.click(reviews.getByRole("button", { name: "Record review" }));

  await section(/^Emergency reviews \(0\)/);
  expect(screen.getByText("Review recorded.")).toBeTruthy();
  expect(writes).toEqual([
    {
      method: "POST",
      path: `${ACCESS}/${EMERGENCY}/review`,
      body: { note: "Both reads match the evacuation" },
    },
  ]);
  expect(document.activeElement?.textContent).toBe("Access queue");
});

test("an emergency stays reviewable after its requester left and when the worker has no record or name to show", async () => {
  queue.reviews = [
    emergency({ person_name: null, assignment_id: null, worker_label: null }),
  ];
  show();

  const reviews = await section(/^Emergency reviews/);

  expect(reviews.getByText(/Staff name not available/)).toBeTruthy();
  expect(reviews.getByText(/may have left/)).toBeTruthy();
  expect(reviews.getByText(/worker’s name isn’t available here/i)).toBeTruthy();
  expect(reviews.queryByRole("link")).toBeNull();
  fireEvent.change(reviews.getByLabelText("Review note"), {
    target: { value: "Checked with the field lead" },
  });
  fireEvent.click(reviews.getByRole("button", { name: "Record review" }));
  await waitFor(() => expect(writes).toHaveLength(1));
});

test("a worker without a name here still links to their record", async () => {
  queue.live = [grant({ worker_label: null })];
  show();

  const live = await section(/^Active grants/);

  expect(
    live.getByRole("link", { name: "Open worker record" }).getAttribute("href"),
  ).toBe(`/workers/${ASSIGNMENT}`);
});

test("an emergency in use has no review form until it ends, and can be ended there", async () => {
  queue.reviews = [
    emergency({ live: true, expires_at: "2099-01-01T00:00:00Z" }),
  ];
  write = () => {
    queue.reviews = [emergency()];

    return Response.json({ changed: true });
  };

  show();

  const reviews = await section(/^Emergency reviews/);

  expect(reviews.queryByLabelText("Review note")).toBeNull();
  expect(reviews.getByText(/review opens when this access ends/i)).toBeTruthy();
  fireEvent.click(
    reviews.getByRole("button", { name: "End emergency access" }),
  );
  await screen.findByLabelText("Review note");
  expect(writes).toEqual([
    { method: "DELETE", path: `${ACCESS}/${EMERGENCY}`, body: null },
  ]);
});

test("someone who manages members but has no clearance sees no queue and no reads", async () => {
  clearance = false;
  show({ role: "admin", canManageMembers: true });

  await screen.findByText("You need Security Clearance");
  expect(
    screen.queryByRole("region", { name: /requests|grants|reviews/i }),
  ).toBeNull();
  expect(screen.queryByRole("region", { name: "Read history" })).toBeNull();
  expect(auditReads).toEqual([]);
  expect(
    screen.getByRole("link", { name: "Open Members" }).getAttribute("href"),
  ).toBe("/settings/teams");
});

test("shows the true counts and says when a list holds only the oldest 200", async () => {
  queue.requests = Array.from({ length: 200 }, (_, index) =>
    entry({ id: id(1000 + index) }),
  );
  queue.live = [grant()];
  counts = { requests: 231 };
  show();

  const requests = await section(/^Access requests \(231\)/);

  expect(requests.getByText(/oldest 200 of 231/)).toBeTruthy();
  const live = await section(/^Active grants \(1\)/);
  expect(live.queryByText(/oldest/)).toBeNull();
  await section(/^Emergency reviews \(0\)/);
});

test("a request can be approved for its period or declined, and a grant shows its age and can be ended", async () => {
  queue.requests = [entry(), entry({ id: id(4), reason: "Curious" })];
  queue.live = [grant()];
  show();

  let requests = await section(/^Access requests \(2\)/);

  expect(requests.getByText("Arrange a visa")).toBeTruthy();

  const [approve] = requests.getAllByRole("button", {
    name: "Approve for 2 days",
  });

  assert.isDefined(approve);
  fireEvent.click(approve);
  requests = await section(/^Access requests \(1\)/);
  fireEvent.click(requests.getByRole("button", { name: "Decline" }));
  await section(/^Access requests \(0\)/);

  const live = await section(/^Active grants \(1\)/);

  expect(live.getByText("Renew insurance")).toBeTruthy();
  expect(live.getByText(/^Granted .* ago\)/)).toBeTruthy();
  fireEvent.click(live.getByRole("button", { name: "End access" }));
  await section(/^Active grants \(0\)/);

  expect(writes).toEqual([
    {
      method: "POST",
      path: `${ACCESS}/${REQUEST}/decision`,
      body: { allow: true, days: 2 },
    },
    {
      method: "POST",
      path: `${ACCESS}/${id(4)}/decision`,
      body: { allow: false },
    },
    { method: "DELETE", path: `${ACCESS}/${GRANT}`, body: null },
  ]);
});

test("explains why a request without a staff name can't be approved, and still lets it be declined", async () => {
  queue.requests = [entry({ person_name: null })];
  show();

  const requests = await section(/^Access requests/);
  const approve = requests.getByRole("button", { name: "Approve for 2 days" });

  expect(disabled(approve)).toBe(true);
  expect(requests.getByText(/can’t approve/i)).toBeTruthy();
  fireEvent.click(requests.getByRole("button", { name: "Decline" }));
  await section(/^Access requests \(0\)/);
  expect(writes).toHaveLength(1);
});

test("the viewer withdraws their own request and can't decide it", async () => {
  queue.requests = [entry({ own: true })];
  show();

  const requests = await section(/^Access requests/);

  expect(
    requests.queryByRole("button", { name: /Approve|Decline/ }),
  ).toBeNull();
  fireEvent.click(requests.getByRole("button", { name: "Withdraw request" }));
  await section(/^Access requests \(0\)/);
  expect(screen.getByText("Request withdrawn.")).toBeTruthy();
  expect(writes).toEqual([
    { method: "DELETE", path: `${ACCESS}/${REQUEST}`, body: null },
  ]);
});

test("after an interrupted change nothing can be repeated until the queue is read again", async () => {
  queue.live = [grant()];
  write = () => {
    accessFails = true;

    throw new TypeError("connection lost");
  };

  show();

  const live = await section(/^Active grants/);
  const end = live.getByRole("button", { name: "End access" });

  fireEvent.click(end);
  fireEvent.click(end);
  await screen.findByRole("alert");
  expect(screen.getByText(/Couldn’t confirm the change/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "End access" })).toBeNull();
  expect(writes).toHaveLength(1);

  accessFails = false;
  without(GRANT);
  press("Refresh queue");
  await section(/^Active grants \(0\)/);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(writes).toHaveLength(1);
});

test("a refused change keeps the queue and shows the route's reason", async () => {
  queue.live = [grant()];
  write = () =>
    Response.json({ error: "Somebody already did." }, { status: 409 });
  show();

  const live = await section(/^Active grants/);

  fireEvent.click(live.getByRole("button", { name: "End access" }));
  await expect(
    screen.findByText("Somebody already did."),
  ).resolves.toBeTruthy();
  expect(disabled(live.getByRole("button", { name: "End access" }))).toBe(
    false,
  );
});

test("the read history pages by the last read and keeps what it has when a page fails", async () => {
  let fails = true;
  const first = [read(9), read(8, { reason: null, person_name: null })];
  audit = (query) => {
    if (!query.has("beforeId")) {
      return Response.json({ has_more: true, reads: first });
    }

    return fails
      ? new Response("", { status: 500 })
      : Response.json({ has_more: false, reads: [read(7)] });
  };

  show();

  const history = await section(/^Read history$/);

  await history.findByText("Reason 9");
  expect(history.getByText("No reason recorded")).toBeTruthy();
  fireEvent.click(history.getByRole("button", { name: "Show older reads" }));
  await history.findByRole("alert");
  expect(history.getByText("Reason 9")).toBeTruthy();
  fails = false;
  fireEvent.click(history.getByRole("button", { name: "Show older reads" }));
  await history.findByText("Reason 7");
  expect(history.getByText("Reason 9")).toBeTruthy();
  expect(
    history.queryByRole("button", { name: "Show older reads" }),
  ).toBeNull();

  const last = first[1];
  assert.isDefined(last);
  expect(Object.fromEntries(auditReads.at(-1) ?? [])).toEqual({
    category: "security",
    beforeAt: last.read_at,
    beforeId: last.id,
  });
});

test("never shows another grant's reads inside an emergency review", async () => {
  queue.reviews = [emergency()];
  audit = (query) =>
    Response.json({
      has_more: false,
      reads: query.has("grantId")
        ? [read(5, { grant_id: GRANT, reason: "Another grant" })]
        : [],
    });
  show();

  const reviews = await section(/^Emergency reviews/);

  fireEvent.click(reviews.getByRole("button", { name: "Show 2 reads" }));
  await reviews.findByRole("alert");
  expect(reviews.queryByText("Another grant")).toBeNull();
});

// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { TryAndCompare } from "../../../../../apps/admin/app/(app)/field-accounts/set-up/try-and-compare";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ENTITY,
  MANIFEST,
  SHADOW,
  compared,
  opening,
  shadowOf,
} from "./opening-shadow-fixture";

import type { OpeningShadowAnswer } from "@asym/api/field-accounts/opening-shadow/answer";

const ROUTE = "/api/admin/field-accounts/opening-shadow";
const SCOPE = { legalEntityId: ENTITY, currency: "usd" };
const NEVER = Promise.withResolvers<Response>().promise;
const ANY_ID: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);

type Answer = () => Promise<Response>;

const bodySchema = z.record(z.string(), z.unknown());

let stored: OpeningShadowAnswer;
let reading: Answer | null;
let asked: string[];
let commands: { path: string; body: z.infer<typeof bodySchema> }[];
let started: Answer;
let steps: Answer[];
let client: QueryClient;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const working = (giftsDone: number, giftsExpected = 1000): Answer =>
  json({ outcome: "working", giftsDone, giftsExpected });

const endsWith =
  (shadow: OpeningShadowAnswer["shadow"], causes: string[] = []) =>
  () => {
    stored = { ...stored, shadow };

    return json(
      causes.length > 0
        ? { outcome: "out_of_date", causes }
        : { outcome: "finished" },
    )();
  };

beforeEach(() => {
  stored = { outcome: "found", opening, shadow: null };
  reading = null;
  asked = [];
  commands = [];
  steps = [];

  started = () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 0 }) };

    return json({
      outcome: "applied",
      shadowId: SHADOW,
      version: 1,
      superseded: false,
    })();
  };

  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      asked.push(address);

      return await (reading ?? json(stored))();
    }

    commands.push({
      path: address,
      body: bodySchema.parse(JSON.parse(z.string().parse(init.body))),
    });

    return await (address === ROUTE ? started : (steps.shift() ?? lost))();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <QueryClientProvider client={client}>
      <TryAndCompare legalEntityId={ENTITY} currency="usd" />
    </QueryClientProvider>,
  );

const section = async () =>
  within(await screen.findByRole("region", { name: "Try and compare" }));

const press = async (name: string) =>
  fireEvent.click(await (await section()).findByRole("button", { name }));

const said = async () =>
  (await section())
    .getAllByRole("status")
    .map(({ textContent }) => textContent)
    .join(" ")
    .trim();

const continued = () =>
  commands.filter(({ path }) => path === `${ROUTE}/continue`).length;

const readAgain = () =>
  act(() =>
    client.invalidateQueries({ queryKey: ["admin", "field-accounts"] }),
  );

describe("AL-1219: reading the comparison", () => {
  it("says that it is loading", async () => {
    reading = () => NEVER;
    show();
    await expect(said()).resolves.toBe("Loading the comparison");
  });

  it("says that it waits while there is no connection", async () => {
    onlineManager.setOnline(false);
    show();
    await expect(said()).resolves.toBe("Waiting for a connection.");
    expect(asked).toEqual([]);
  });

  it("says that it couldn't read, and reads again when asked", async () => {
    reading = json({ error: "Service unavailable" }, { status: 503 });
    show();
    const part = await section();
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("Couldn’t read the comparison");
    expect(part.queryByRole("button", { name: "Compare now" })).toBeNull();

    const tryAgain = async () => {
      const button = await part.findByRole("button", { name: "Try again" });
      button.focus();
      fireEvent.click(button);
    };

    const heading = part.getByRole("heading", { name: "Try and compare" });
    await tryAgain();
    await waitFor(() => expect(asked).toHaveLength(2));
    await part.findByRole("alert");
    expect(document.activeElement).toBe(heading);

    reading = null;
    await tryAgain();
    await part.findByRole("button", { name: "Compare now" });
    expect(part.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("keeps the last reading when it can't be refreshed, and says that it may be old", async () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    show();
    const part = await section();
    await part.findByText("600 of 1,000 gifts");
    reading = lost;
    await readAgain();
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("Couldn’t refresh");
    expect(problem.textContent).toContain(
      "This is the last reading. It may be out of date.",
    );
    expect(part.getByText("600 of 1,000 gifts")).toBeTruthy();
  });

  it.each([403, 404])(
    "leaves no trace for somebody who may not prepare an opening (%i)",
    async (status) => {
      reading = json({ error: "Not found" }, { status });
      const view = show();
      await waitFor(() => expect(view.container.innerHTML).toBe(""));
    },
  );

  it("takes back what it showed once the access has ended", async () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    const view = show();
    await (await section()).findByText("600 of 1,000 gifts");
    reading = json({ error: "Not found" }, { status: 404 });
    await readAgain();
    await waitFor(() =>
      expect(view.container.textContent).toBe(
        "You can’t see this comparison any more. Ask an administrator of your organization if you still need it.",
      ),
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    await waitFor(() => expect(client.getQueryCache().getAll()).toEqual([]));
  });
});

describe("AL-1219: comparing a prepared opening with the real gifts", () => {
  it("always says that it only reads, and offers nothing to click while no opening is prepared", async () => {
    stored = { outcome: "found", opening: null, shadow: null };
    show();
    const part = await section();
    await part.findByText(
      "No opening is prepared. Prepare one under Your setup first.",
    );

    expect(
      part.getByRole("heading", { name: "Compare against your real records" }),
    ).toBeTruthy();
    expect(
      part.getByText(
        "Read-only comparison - no balances, reservations, obligations, statements, messages, accounting releases, payroll drafts, reimbursements, provider writes, or external feeds will be created.",
      ),
    ).toBeTruthy();
    expect(part.queryByRole("button")).toBeNull();
    expect(asked).toEqual([`${ROUTE}?legalEntityId=${ENTITY}&currency=usd`]);
  });

  it("starts once, goes on call after call, and says what it found", async () => {
    const gate = Promise.withResolvers<true>();
    const last = Promise.withResolvers<true>();
    steps = [
      working(200),
      async () => {
        await gate.promise;

        return await working(1000)();
      },
      async () => {
        await last.promise;

        return await endsWith(compared())();
      },
    ];
    show();
    await press("Compare now");
    const part = await section();
    await part.findByText("200 of 1,000 gifts");
    expect(part.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "20",
    );
    await expect(said()).resolves.toBe("Working through the gifts");
    gate.resolve(true);
    await part.findByText("1,000 of 1,000 gifts");
    await expect(said()).resolves.toBe("Comparing the figures");
    last.resolve(true);
    await part.findByRole("button", { name: "Compare again" });
    await expect(said()).resolves.toBe("The figures match.");
    expect(part.queryByRole("progressbar")).toBeNull();

    const step = {
      path: `${ROUTE}/continue`,
      body: { ...SCOPE, shadowId: SHADOW },
    };

    expect(commands).toEqual([
      {
        path: ROUTE,
        body: {
          ...SCOPE,
          manifestId: MANIFEST,
          expectedVersion: 0,
          commandId: ANY_ID,
        },
      },
      step,
      step,
      step,
    ]);
  });

  it("stops when the person pauses it, and goes on from there without a new start", async () => {
    const gate = Promise.withResolvers<true>();
    steps = [
      async () => {
        await gate.promise;
        stored = { ...stored, shadow: shadowOf({ giftsDone: 200 }) };

        return await working(200)();
      },
      endsWith(compared()),
    ];
    show();
    const part = await section();
    const button = await part.findByRole("button", { name: "Compare now" });
    button.focus();
    fireEvent.click(button);
    await press("Pause");
    await part.findByRole("button", { name: "Pausing…" });
    gate.resolve(true);
    await part.findByRole("button", { name: "Continue the comparison" });
    await expect(said()).resolves.toBe("Paused.");
    expect(
      part.getByText(
        "This comparison isn’t finished. What is done so far is kept. You or a colleague can continue it.",
      ),
    ).toBeTruthy();
    expect(part.getByText("200 of 1,000 gifts")).toBeTruthy();
    expect(continued()).toBe(1);
    expect(document.activeElement).toBe(button);

    await press("Continue the comparison");
    await part.findByRole("button", { name: "Compare again" });
    expect(commands.map(({ path }) => path)).toEqual([
      ROUTE,
      `${ROUTE}/continue`,
      `${ROUTE}/continue`,
    ]);
  });

  it("says what a colleague's work found after a pause", async () => {
    const gate = Promise.withResolvers<true>();
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    steps = [
      async () => {
        await gate.promise;

        return await working(700)();
      },
    ];
    show();
    await press("Continue the comparison");
    await press("Pause");
    gate.resolve(true);
    const part = await section();
    await part.findByRole("button", { name: "Continue the comparison" });
    await expect(said()).resolves.toBe("Paused.");

    stored = { ...stored, shadow: compared() };
    await readAgain();
    await part.findByRole("button", { name: "Compare again" });
    await expect(said()).resolves.toBe("The figures match.");
  });

  it("takes the second click of a double click for no pause", async () => {
    steps = [endsWith(compared())];
    show();
    const part = await section();
    const button = await part.findByRole("button", { name: "Compare now" });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    await part.findByRole("button", { name: "Compare again" });
    expect(continued()).toBe(1);
  });

  it("goes on with a comparison that somebody left half done", async () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    steps = [endsWith(compared())];
    show();
    const part = await section();
    await part.findByText("600 of 1,000 gifts");
    await press("Continue the comparison");
    await part.findByRole("button", { name: "Compare again" });
    expect(commands.map(({ path }) => path)).toEqual([`${ROUTE}/continue`]);
  });

  it("asks again after a lost answer, and says how to go on when it stays lost", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    steps = [working(200), lost, working(400), lost, lost, lost];
    show();
    await press("Compare now");
    const part = await section();
    await vi.advanceTimersByTimeAsync(10_000);
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("The comparison stopped");
    expect(problem.textContent).toContain(
      "What is done so far is kept. Continue the comparison: no gift is counted twice.",
    );
    expect(continued()).toBe(6);

    steps = [endsWith(compared())];
    await press("Continue the comparison");
    await part.findByRole("button", { name: "Compare again" });
    expect(part.queryByRole("alert")).toBeNull();
  });

  it("says what was found when only the answers to the last step were lost", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored = { ...stored, shadow: shadowOf() };
    steps = [
      lost,
      lost,
      () => {
        stored = { ...stored, shadow: compared() };

        return lost();
      },
    ];
    show();
    await press("Continue the comparison");
    const part = await section();
    await vi.advanceTimersByTimeAsync(10_000);
    await part.findByRole("button", { name: "Compare again" });
    expect(continued()).toBe(3);
    expect(part.queryByRole("alert")).toBeNull();
    await expect(said()).resolves.toBe("The figures match.");
  });

  it("takes an error back once a colleague has finished the comparison", async () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    steps = [json({ error: "Reload the page to go on." }, { status: 409 })];
    show();
    await press("Continue the comparison");
    const part = await section();
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("The comparison stopped");
    await readAgain();
    expect(part.getByRole("alert")).toBeTruthy();

    stored = { ...stored, shadow: compared() };
    await readAgain();
    await part.findByRole("button", { name: "Compare again" });
    expect(part.queryByRole("alert")).toBeNull();
    await expect(said()).resolves.toBe("The figures match.");
  });

  it("goes on with a comparison that did start although the answer was lost", async () => {
    const accepted = started;

    started = async () => {
      await accepted();

      return await lost();
    };

    show();
    await press("Compare now");
    const part = await section();
    await part.findByRole("button", { name: "Continue the comparison" });
    expect(part.queryByRole("alert")).toBeNull();
    await expect(said()).resolves.toBe("The comparison started.");
  });

  it("sends the same start again when its answer is lost", async () => {
    started = lost;
    show();
    await press("Compare now");
    const part = await section();
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toBe(
      "The comparison may have startedTry again: it won’t start twice.",
    );

    started = json({
      outcome: "exact_replay",
      shadowId: SHADOW,
      version: 1,
      superseded: false,
    });
    steps = [endsWith(compared())];
    await press("Compare now");
    await part.findByRole("button", { name: "Compare again" });
    const [first, second] = commands;
    expect(second).toEqual(first);
  });

  it("doesn't put a start aside for later when there is no connection", async () => {
    show();
    const part = await section();
    const button = await part.findByRole("button", { name: "Compare now" });
    onlineManager.setOnline(false);
    started = lost;
    fireEvent.click(button);
    await part.findByRole("alert");
    expect(commands).toHaveLength(1);
    onlineManager.setOnline(true);
    await waitFor(() => expect(asked.length).toBeGreaterThan(1));
    expect(commands).toHaveLength(1);
  });

  it("doesn't claim a result when the last step was answered but the reading after it failed", async () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    const finish = endsWith(compared());
    steps = [
      () => {
        reading = lost;

        return finish();
      },
    ];
    show();
    await press("Continue the comparison");
    const part = await section();
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("Couldn’t refresh");
    await expect(said()).resolves.toBe("");
    expect(part.getByText("600 of 1,000 gifts")).toBeTruthy();
    expect(continued()).toBe(1);

    reading = null;
    await press("Try again");
    await part.findByRole("button", { name: "Compare again" });
    await expect(said()).resolves.toBe("The figures match.");
    expect(part.queryByRole("alert")).toBeNull();
    expect(continued()).toBe(1);
  });

  it("goes on without a second start when the start was answered but the reading after it failed", async () => {
    const accepted = started;

    started = () => {
      reading = lost;

      return accepted();
    };

    steps = [json({ error: "Reload the page" }, { status: 409 })];
    show();
    await press("Compare now");
    const part = await section();
    await part.findByText("The comparison stopped");
    expect(part.getByText("Couldn’t refresh")).toBeTruthy();

    reading = null;
    steps = [endsWith(compared())];
    await press("Try again");
    await press("Continue the comparison");
    await part.findByRole("button", { name: "Compare again" });
    expect(commands.map(({ path }) => path)).toEqual([
      ROUTE,
      `${ROUTE}/continue`,
      `${ROUTE}/continue`,
    ]);
  });

  it("waits before it asks again while a colleague works on the same comparison", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    steps = [working(200), working(200), endsWith(compared())];
    show();
    await press("Compare now");
    await waitFor(() => expect(continued()).toBe(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(continued()).toBe(2);
    await vi.advanceTimersByTimeAsync(1500);
    expect(continued()).toBe(3);
  });

  it("asks for nothing more once the person has left", async () => {
    const gate = Promise.withResolvers<true>();
    steps = [
      async () => {
        await gate.promise;

        return await working(200)();
      },
      () => NEVER,
    ];
    const view = show();
    await press("Compare now");
    await waitFor(() => expect(continued()).toBe(1));
    view.unmount();
    gate.resolve(true);
    await act(() => client.cancelQueries());
    await vi.waitFor(() => expect(client.isMutating()).toBe(0));
    expect(continued()).toBe(1);
  });
});

describe("AL-1219: a comparison that no longer fits", () => {
  const OTHER = "a2222222-2222-4222-8222-222222222222";
  const YOUR_SETUP = ["admin", "field-accounts", "opening-of-a-neighbour"];

  const NO_LONGER_FITS =
    "The prepared opening no longer fits. Review it under Your setup.";

  const setUpWasReadAgain = () =>
    client.getQueryState(YOUR_SETUP)?.isInvalidated;

  beforeEach(() => {
    client.setQueryData(YOUR_SETUP, "as it was");
  });

  it("says why a start is refused, reads the set-up again, and then uses what is there now", async () => {
    const accepted = started;

    const refusal =
      "The opening or the comparison changed since you opened this page. Check what is shown now, then compare again.";

    started = () => {
      stored = {
        ...stored,
        opening: { ...opening, manifestId: OTHER, version: 2 },
      };

      return json({ error: refusal, code: "stale" }, { status: 409 })();
    };

    show();
    await press("Compare now");
    const part = await section();
    const problem = await part.findByRole("alert");
    expect(problem.textContent).toContain("The comparison didn’t start");
    expect(problem.textContent).toContain(refusal);
    expect(setUpWasReadAgain()).toBe(true);

    started = accepted;
    steps = [endsWith(compared())];
    await press("Compare now");
    await part.findByRole("button", { name: "Compare again" });
    const [first, second] = commands;
    expect(second?.body.manifestId).toBe(OTHER);
    expect(second?.body.commandId).not.toBe(first?.body.commandId);
  });

  it("offers a new comparison instead of the rest of an old one, and says why", async () => {
    stored = {
      ...stored,
      shadow: shadowOf({
        giftsDone: 600,
        changes: ["manifest_not_current", "links_changed", "rules_changed"],
      }),
    };
    steps = [endsWith(compared({}, { version: 2 }))];
    show();
    const part = await section();

    const reasons = within(
      await part.findByRole("list", { name: "What changed" }),
    ).getAllByRole("listitem");

    expect(reasons.map(({ textContent }) => textContent)).toEqual([
      "The prepared opening was replaced or discarded.",
      "A fund or worker counts for a field account differently now.",
      "Asym’s own counting rules were updated.",
    ]);
    expect(
      part.queryByRole("button", { name: "Continue the comparison" }),
    ).toBeNull();

    await press("Compare again");
    await part.findByText("The figures match.");
    expect(commands[0]?.body.expectedVersion).toBe(1);
  });

  it("keeps the reasons that only the last step knew, until a new comparison starts", async () => {
    const kept = shadowOf({ version: 1 });
    steps = [
      working(1000),
      endsWith(kept, ["payment_open", "gift_not_posted"]),
    ];
    show();
    await press("Compare now");
    const part = await section();
    const reasons = await part.findByRole("list", { name: "What changed" });
    expect(reasons.textContent).toBe(NO_LONGER_FITS);
    await expect(said()).resolves.toBe("This comparison can’t go on.");
    expect(setUpWasReadAgain()).toBe(true);

    steps = [endsWith(compared({}, { version: 2 }))];
    await press("Compare again");
    await part.findByText("The figures match.");
    expect(part.queryByRole("list", { name: "What changed" })).toBeNull();
    expect(commands.at(-2)?.body.expectedVersion).toBe(1);
  });

  it("says that a newer comparison took the place of the one that ran here", async () => {
    stored = { ...stored, shadow: shadowOf({ giftsDone: 600 }) };
    steps = [
      endsWith(shadowOf({ id: OTHER, version: 2, giftsDone: 5 }), [
        "shadow_not_current",
      ]),
    ];
    show();
    await press("Continue the comparison");
    const part = await section();
    await part.findByText("5 of 1,000 gifts");
    await expect(said()).resolves.toBe(
      "A newer comparison was started. It is shown here.",
    );
    expect(part.getByRole("status").className).not.toContain("sr-only");
    expect(
      part.getByRole("button", { name: "Continue the comparison" }),
    ).toBeTruthy();
    expect(part.queryByRole("list", { name: "What changed" })).toBeNull();
  });

  it("keeps a result when something under it changed, and warns that it is out of date", async () => {
    stored = {
      ...stored,
      shadow: { ...compared(), changes: ["environment_changed"] },
    };
    show();
    const part = await section();

    const note = within(
      await part.findByRole("note", { name: "This result is out of date" }),
    );

    expect(
      note.getByText(
        "The comparison comes from another environment, such as practice data.",
      ),
    ).toBeTruthy();
    expect(part.getByRole("button", { name: "Compare again" })).toBeTruthy();
  });

  it("offers nothing more once the Field Accounts have started", async () => {
    stored = {
      ...stored,
      shadow: { ...compared(), changes: ["already_started", "links_changed"] },
    };
    show();
    const part = await section();
    await part.findByText(
      "Field Accounts have started, so there’s nothing left to compare here.",
    );
    expect(part.queryByRole("button")).toBeNull();
    expect(part.queryByRole("list", { name: "What changed" })).toBeNull();
  });

  it.each([
    [
      1,
      "1 gift was posted or changed after this comparison, so the result doesn’t show it as it is now. Compare again to include that.",
    ],
    [
      1200,
      "1,200 gifts were posted or changed after this comparison, so the result doesn’t show them as they are now. Compare again to include that.",
    ],
  ])(
    "says that the result shows %i later gifts as they were",
    async (since, words) => {
      stored = {
        ...stored,
        shadow: compared({ gifts: { compared: 1000, failed: 0, since } }),
      };
      show();
      const part = await section();
      await part.findByText(words);
      expect(part.getByRole("button", { name: "Compare again" })).toBeTruthy();
    },
  );
});

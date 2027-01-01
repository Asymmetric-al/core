// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  BO,
  destinations,
  domain,
  live,
  proof,
  proved,
  PUBLIC,
  review,
  routeTest,
  SETUP_ID,
  TEST_ID,
  testMailbox,
} from "../address-fixture";
import type { OpenDetails, OpenReview } from "../address-fixture";
import { answers, conflict, lost, refuses } from "../address-page";
import type { Answer } from "../address-page";
import { FINE, inUse, openSettings, panel, press } from "../settings-page";
import {
  choosePerson,
  DESTINATIONS,
  DETAILS,
  REPLIES,
  REVIEW,
} from "../setup-page";

const anyText: unknown = expect.any(String);

const PASSED = "The test passed";
const RUNNING = "The test is running";
const TITLE = `Test ${PUBLIC}`;
const USE = "Use the new test";
const AGAIN = "Test again";
const SEND = "Send the test message";

const STILL_TESTED =
  "This address still counts as tested, also while a new test runs.";

const CHANGED_CONNECTION =
  "The receiving connection changed after the last test, so it no longer counts.";

const NEXT_TEST_ID = "00000000-0000-4000-8000-00000000e002";

const AT = "2026-12-29T10:05:00.000Z";
const LATER = "2026-12-29T10:07:00.000Z";
const UNTIL = "2027-01-05T10:07:00.000Z";

type Test = NonNullable<ReturnType<typeof destinations>["route"]>;

type Proof = Parameters<typeof proof>[0];

afterEach(cleanup);

const tested = (change: Partial<Test> = {}) =>
  answers(
    destinations({ mailboxes: [testMailbox()], route: routeTest(change) }),
  );

const arrived = (arrivedAt: string) => ({ arrivedAt, problem: null });

const complete = {
  newMessage: arrived(AT),
  reply: arrived(LATER),
  unmet: [],
} satisfies Partial<Test>;

const accepted = (change: Partial<Test> = {}) =>
  tested({
    ...complete,
    state: "accepted",
    acceptedAt: LATER,
    monitoredBy: BO,
    ...change,
  });

const times = {
  newMessageAt: AT,
  replyAt: LATER,
  provedAt: LATER,
  expiresAt: UNTIL,
} satisfies Proof;

const passed = proved(times);

const ended = (reason: string, change: Proof = {}) =>
  proof({ state: "expired", reason, ...times, ...change });

const unproved = (reason: string | null, state = "expired") =>
  ({ outcome: "route_unproved", state, reason }) as const;

const LOST = unproved("connection_changed");

const UNUSED = { outcome: "test_unused" } as const;

const open = ({
  found = {},
  known = accepted(),
  reads = {},
  route = passed,
  stored = {},
  writes,
}: {
  found?: Partial<OpenReview>;
  known?: Answer;
  reads?: Record<string, Answer>;
  route?: OpenDetails["route"];
  stored?: Partial<OpenDetails>;
  writes?: Answer[];
} = {}) =>
  openSettings(found, {
    reads: { [DESTINATIONS]: known, ...reads },
    stored: inUse({ route, ...stored }),
    writes,
  });

const top = async () => within(await panel(PUBLIC));

const card = async () => within(await panel("Test"));

const heading = async (name: string) =>
  await (await card()).findByRole("heading", { level: 3, name });

const shownTimes = async () => {
  const parts = await (await card()).findAllByRole("listitem");

  return parts
    .map((part) => part.querySelector("time")?.dateTime)
    .filter(Boolean);
};

describe("the test of a live address", () => {
  it("shows what it proved, and asks for nothing", async () => {
    open();
    await heading(PASSED);
    const place = await card();

    await expect(shownTimes()).resolves.toStrictEqual([LATER, AT]);
    expect(
      place.getByText(
        "You don’t have to repeat it. This page tells you when a new test is needed.",
      ),
    ).toBeTruthy();
    await expect(
      place.findByText("Bo reads what arrives here."),
    ).resolves.toBeTruthy();
    expect(place.getByRole("button", { name: AGAIN })).toBeTruthy();
    expect(place.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(place.queryByText(/Activate the inbox/)).toBeNull();
    expect((await top()).getByText(FINE)).toBeTruthy();
  });

  it.each([
    ["the time to use a new one is over", ended("not_used_in_time")],
    ["the person who accepted it has left", ended("person_inactive")],
  ])("still shows it when %s", async (_what, route) => {
    open({ route });
    await heading(PASSED);

    await expect(shownTimes()).resolves.toStrictEqual([LATER, AT]);
  });

  it("gives it no times that belong to a newer one that ran out", async () => {
    open({
      known: tested({ state: "expired", reply: arrived(LATER) }),
      route: ended("check_expired", { provedAt: null }),
    });

    await heading(PASSED);
    expect(
      (await card()).getByText(
        "A newer test ran out before everything had arrived. The one that passed is still valid.",
      ),
    ).toBeTruthy();
    await expect(shownTimes()).resolves.toStrictEqual([]);
  });

  it("can be repeated without a doubt about the address", async () => {
    const { reads } = open({
      writes: [answers({ outcome: "started", checkId: NEXT_TEST_ID })],
    });

    await heading(PASSED);
    press(AGAIN);
    await heading(TITLE);
    expect((await card()).getByText(STILL_TESTED)).toBeTruthy();

    press("Back to the last test");
    await heading(PASSED);
    press(AGAIN);
    await heading(TITLE);

    reads[DESTINATIONS] = tested({ id: NEXT_TEST_ID });
    reads[DETAILS] = answers(inUse({ route: proof({ state: "checking" }) }));
    press(SEND);
    await heading(RUNNING);
    expect((await card()).getByText(STILL_TESTED)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });
});

describe("a live address that lost its test", () => {
  const broken = {
    found: { unmet: [LOST] },
    route: ended("connection_changed"),
  };

  it("leads from the problem to the test, with the reason", async () => {
    open(broken);
    const address = await top();
    await address.findByRole("heading", {
      name: "This address has to be tested again",
    });
    expect(address.getByText(CHANGED_CONNECTION)).toBeTruthy();

    await heading(TITLE);
    press("Go to the test");
    const place = await card();

    expect(document.activeElement).toBe(
      place.getByRole("heading", { level: 2, name: "Test" }),
    );
    expect(place.getByText(CHANGED_CONNECTION)).toBeTruthy();
  });

  it("starts a new one", async () => {
    const { reads, sent } = open({
      ...broken,
      writes: [answers({ outcome: "started", checkId: TEST_ID })],
    });

    await heading(TITLE);
    reads[DESTINATIONS] = tested();
    press(SEND);

    const running = await heading(RUNNING);
    expect(document.activeElement).toBe(running);
    expect(sent).toStrictEqual([
      {
        path: `${REPLIES}/route-checks`,
        body: {
          requestId: anyText,
          setupId: SETUP_ID,
          generation: 2,
          testMailboxId: testMailbox().id,
        },
      },
    ]);
    expect((await card()).queryByText(/still counts/)).toBeNull();
  });

  it("says when a test that passed was never used", async () => {
    open({
      found: { unmet: [unproved("not_used_in_time")] },
      route: ended("not_used_in_time"),
    });

    const words = "The last test passed, but nobody used it within seven days.";

    await heading(TITLE);
    expect((await card()).getByText(words)).toBeTruthy();
    expect((await top()).getByText(words)).toBeTruthy();
  });

  it("goes by the newest review, and reads the rest again", async () => {
    const { asked } = open({ found: { unmet: [LOST] } });
    await heading(TITLE);
    expect((await card()).getByText(CHANGED_CONNECTION)).toBeTruthy();

    await waitFor(() => {
      expect(asked.filter((path) => path === DETAILS)).toHaveLength(2);
    });
  });

  it.each([
    [
      "how the test stands",
      proof({ state: "missing" }),
      unproved(null, "checking"),
    ],
    [
      "why the test doesn’t count",
      ended("connection_changed"),
      unproved("receiving_not_ready"),
    ],
  ])(
    "reads the rest again when only %s has changed",
    async (_what, route, problem) => {
      const { asked } = open({ found: { unmet: [problem] }, route });
      await heading(TITLE);

      await waitFor(() => {
        expect(asked.filter((path) => path === DETAILS)).toHaveLength(2);
      });
    },
  );

  it("shows a test that somebody else started meanwhile", async () => {
    const { client, reads } = open(broken);
    await heading(TITLE);

    reads[DESTINATIONS] = tested({ id: NEXT_TEST_ID });
    reads[DETAILS] = answers(inUse({ route: proof({ state: "checking" }) }));
    reads[REVIEW] = answers(
      review({ setup: live(), unmet: [unproved(null, "checking")] }),
    );
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });

    await expect(heading(RUNNING)).resolves.toBeTruthy();
    expect((await top()).getByText("A test is running.")).toBeTruthy();
  });

  it("only says that sending is off when it is off", async () => {
    open({
      ...broken,
      known: answers(destinations({ enabled: false })),
    });

    await heading(TITLE);
    expect(
      (await card()).getByText("Test messages can’t be sent yet."),
    ).toBeTruthy();
  });

  it("checks its domain first when the last check is too old", async () => {
    const connection = (state: "ready" | "unknown") => ({
      state: "ready" as const,
      reason: null,
      domains: [domain({ state })],
    });

    const { reads, sent, writes } = open({
      ...broken,
      stored: { connection: connection("unknown") },
    });

    await heading(TITLE);
    const place = await card();
    expect(
      place.getByText("First make sure that this domain can receive mail."),
    ).toBeTruthy();
    expect(
      place.getByText(
        "in.church.example: It was ready at the last check. That was more than a day ago.",
      ),
    ).toBeTruthy();
    expect(place.queryByRole("button", { name: SEND })).toBeNull();

    writes.push(async () => {
      reads[DETAILS] = answers(
        inUse({ connection: connection("ready"), route: broken.route }),
      );

      return Response.json({ outcome: "checked", domain: domain() });
    });

    const check = place.getByRole("button", {
      name: "Check in.church.example",
    });

    check.focus();
    fireEvent.click(check);

    await expect(
      place.findByRole("button", { name: SEND }),
    ).resolves.toBeTruthy();
    expect(document.activeElement).toBe(await heading(TITLE));
    expect(sent.map(({ body }) => body)).toStrictEqual([
      { domain: "in.church.example" },
    ]);
  });
});

describe("a newer test that a live address doesn’t use yet", () => {
  it("waits for a current review before offering to use a new test", async () => {
    const { client, reads } = open({ found: { unmet: [UNUSED] } });
    await heading(USE);
    (await card()).getByRole("button", { name: USE }).focus();
    reads[REVIEW] = lost;
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    await screen.findByText("Couldn’t load how this address stands");

    const test = await card();
    expect(test.queryByRole("button", { name: USE })).toBeNull();
    expect(test.queryByText(PASSED)).toBeNull();
    expect(document.activeElement).toBe(
      test.getByRole("heading", { level: 2 }),
    );
    reads[REVIEW] = answers(review({ setup: live() }));
    fireEvent.click(test.getByRole("button", { name: "Try again" }));
    await heading(PASSED);
  });

  const unused = { found: { unmet: [UNUSED] } };

  const usesIt = ({ reads, writes }: ReturnType<typeof open>) => {
    const setup = live({ revision: 4 });

    writes.push(async () => {
      reads[REVIEW] = answers(review({ setup }));
      reads[DETAILS] = answers(inUse({ setup, route: passed }));

      return Response.json(setup);
    });
  };

  it("is named at the top, with the way to its button", async () => {
    open(unused);
    const address = await top();
    await address.findByRole("heading", {
      name: "The new test isn’t in use yet",
    });
    expect(
      address.getByText(
        "A newer test has passed, but this address still counts on the one that was lost.",
      ),
    ).toBeTruthy();
    expect(
      address.getByText(
        "New mail still comes in. Replies can’t leave until this is put right.",
      ),
    ).toBeTruthy();

    const use = await heading(USE);
    press("Go to the test");
    const place = await card();

    expect(document.activeElement).toBe(
      place.getByRole("heading", { level: 2, name: "Test" }),
    );
    expect(use.parentElement?.querySelector("time")?.dateTime).toBe(UNTIL);
    await expect(heading(PASSED)).resolves.toBeTruthy();
  });

  it("is shown with its time as soon as the page has caught up", async () => {
    const { asked, reads } = open({
      ...unused,
      route: ended("connection_changed"),
    });

    const use = await heading(USE);
    reads[DETAILS] = answers(inUse({ route: passed }));

    await waitFor(() => {
      expect(asked.filter((path) => path === DETAILS)).toHaveLength(2);
    });
    expect(use.parentElement?.querySelector("time")).toBeNull();
  });

  it("doesn’t count yet when one more test is wanted", async () => {
    open(unused);
    await heading(USE);
    await heading(PASSED);
    press(AGAIN);
    await heading(TITLE);

    expect(screen.queryByText(/still counts as tested/)).toBeNull();
    await expect(heading(USE)).resolves.toBeTruthy();
  });

  it("is used with one press", async () => {
    const view = open(unused);
    usesIt(view);
    await heading(USE);
    expect(view.sent).toStrictEqual([]);

    press(USE);
    await expect((await top()).findByText(FINE)).resolves.toBeTruthy();
    expect(view.sent).toStrictEqual([
      {
        path: `${DETAILS}/activate`,
        body: { requestId: anyText, expectedRevision: 3 },
      },
    ]);

    const place = await card();
    await waitFor(() => {
      expect(place.queryByRole("heading", { name: USE })).toBeNull();
    });
    expect(document.activeElement).toBe(await heading(PASSED));
  });

  it("comes up after the test was accepted, and isn’t used by itself", async () => {
    const { reads, sent, writes } = open({
      found: { unmet: [unproved("not_accepted", "checking")] },
      known: tested(complete),
      route: proof({ state: "checking", reason: "not_accepted" }),
    });

    await heading("Both messages arrived");
    await choosePerson(/^Bo/u);
    writes.push(async () => {
      reads[DESTINATIONS] = accepted();
      reads[DETAILS] = answers(inUse({ route: passed }));
      reads[REVIEW] = answers(review({ setup: live(), ...unused.found }));

      return Response.json({ outcome: "accepted" });
    });
    press("Accept the test");

    const use = await heading(USE);
    await heading(PASSED);
    expect(document.activeElement).toBe(use);
    expect(sent.map(({ path }) => path)).toStrictEqual([
      `${REPLIES}/route-checks/${TEST_ID}/accept`,
    ]);
  });

  it("waits until the whole page knows about the acceptance", async () => {
    const answer = Promise.withResolvers<undefined>();

    const { asked, reads, writes } = open({
      found: { unmet: [unproved("not_accepted", "checking")] },
      known: tested(complete),
      route: proof({ state: "checking", reason: "not_accepted" }),
    });

    await heading("Both messages arrived");
    await choosePerson(/^Bo/u);

    writes.push(async () => {
      reads[DETAILS] = async () => {
        await answer.promise;

        return Response.json(inUse({ route: passed }));
      };

      reads[DESTINATIONS] = accepted();
      reads[REVIEW] = answers(review({ setup: live(), ...unused.found }));

      return Response.json({ outcome: "accepted" });
    });
    press("Accept the test");
    await (
      await top()
    ).findByRole("heading", {
      name: "The new test isn’t in use yet",
    });
    expect(asked.filter((path) => path === DETAILS)).toHaveLength(2);
    expect(screen.queryByRole("heading", { name: USE })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Both messages arrived" }),
    ).toBeTruthy();

    answer.resolve(undefined);
    await expect(heading(USE)).resolves.toBeTruthy();
  });

  it("isn’t used when somebody else changed the address, until it is pressed again", async () => {
    const view = open(unused);
    const setup = live({ revision: 4 });

    view.writes.push(async () => {
      view.reads[REVIEW] = answers(review({ setup, ...unused.found }));
      view.reads[DETAILS] = answers(inUse({ setup, route: passed }));

      return await conflict("setup_changed", { current: setup })();
    });
    await heading(USE);
    press(USE);

    const place = await card();
    await expect(
      place.findByText(
        "Somebody else changed this address. Check it again before you use the test.",
      ),
    ).resolves.toBeTruthy();
    expect(place.getByText("The new test isn’t in use")).toBeTruthy();

    usesIt(view);
    press(USE);
    await waitFor(() => {
      expect(view.sent.map(({ body }) => body.expectedRevision)).toStrictEqual([
        3, 4,
      ]);
    });
  });

  it("asks for a new test when this one is lost as well", async () => {
    const { reads, writes } = open(unused);

    writes.push(async () => {
      reads[REVIEW] = answers(review({ setup: live(), unmet: [LOST] }));
      reads[DETAILS] = answers(inUse({ route: ended("connection_changed") }));

      return await conflict("setup_not_ready", { unmet: [LOST] })();
    });
    await heading(USE);
    press(USE);
    await heading(TITLE);
    const place = await card();

    expect(place.getByText(CHANGED_CONNECTION)).toBeTruthy();
    expect(place.queryByRole("heading", { name: USE })).toBeNull();
  });

  it("sends the same request again when the answer got lost", async () => {
    const view = open({ ...unused, writes: [lost] });
    await heading(USE);
    press(USE);
    await expect(
      (await card()).findByText("Your change isn’t confirmed"),
    ).resolves.toBeTruthy();

    usesIt(view);
    press("Send again");
    await expect((await top()).findByText(FINE)).resolves.toBeTruthy();
    expect(view.sent).toHaveLength(2);
    expect(view.sent.at(1)).toStrictEqual(view.sent.at(0));
  });

  it("retains the request to use a test when its answer and the next read both fail", async () => {
    const view = open(unused);

    view.writes.push(async () => {
      view.reads[REVIEW] = lost;

      return await lost();
    });
    await heading(USE);
    press(USE);

    const section = await card();
    await section.findByText("Couldn’t load the test status");
    view.reads[REVIEW] = answers(review({ setup: live(), ...unused.found }));
    fireEvent.click(section.getByRole("button", { name: "Try again" }));
    await section.findByText("Your change isn’t confirmed");
    expect(view.sent).toHaveLength(1);

    usesIt(view);
    press("Send again");
    await expect((await top()).findByText(FINE)).resolves.toBeTruthy();
    expect(view.sent).toHaveLength(2);
    expect(view.sent.at(1)).toStrictEqual(view.sent.at(0));
  });

  it("does not offer an old retry after the address has used that test", async () => {
    const view = open(unused);
    const setup = live({ revision: 4 });

    view.writes.push(async () => {
      view.reads[REVIEW] = answers(review({ setup }));
      view.reads[DETAILS] = answers(inUse({ setup, route: passed }));

      return await lost();
    });
    await heading(USE);
    press(USE);
    await expect((await top()).findByText(FINE)).resolves.toBeTruthy();
    view.reads[REVIEW] = answers(review({ setup, ...unused.found }));
    await view.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await heading(USE);
    expect((await card()).getByRole("button", { name: USE })).toBeTruthy();
    expect(view.sent).toHaveLength(1);
  });
});

describe("a live address that gets no mail", () => {
  const WAITS = "Testing has to wait until the problem above is solved.";

  const paused = {
    unmet: [{ outcome: "connection_not_ready", reason: "paused" }],
  } satisfies Partial<OpenReview>;

  it("offers no test", async () => {
    const { asked } = open({ found: paused });
    const place = await card();

    expect(place.getByText(WAITS)).toBeTruthy();
    expect(place.queryByRole("button")).toBeNull();
    expect(asked).not.toContain(DESTINATIONS);
  });

  it("keeps the focus at the test when mail stops", async () => {
    const { client, reads } = open();
    await heading(PASSED);
    const place = await card();
    place.getByRole("button", { name: AGAIN }).focus();

    reads[REVIEW] = answers(review({ setup: live(), ...paused }));
    await client.invalidateQueries();
    await place.findByText(WAITS);
    expect(document.activeElement).toBe(
      place.getByRole("heading", { level: 2, name: "Test" }),
    );
  });

  it("is looked at again when a test finds it", async () => {
    const { reads } = open({
      found: { unmet: [unproved(null, "checking")] },
      known: tested({
        unmet: [
          {
            code: "receiving_not_ready",
            message: "Asym can’t receive mail at this address right now.",
          },
        ],
      }),
      route: proof({ state: "checking" }),
    });

    await heading(RUNNING);
    reads[REVIEW] = answers(review({ setup: live(), ...paused }));
    press("Look at the connection");
    const address = await top();

    expect(document.activeElement).toBe(
      address.getByRole("heading", { level: 2, name: PUBLIC }),
    );
    await expect(
      address.findByRole("heading", { name: "Receiving is paused" }),
    ).resolves.toBeTruthy();
  });
});

describe("somebody without the right to test", () => {
  const known = refuses(403, { error: "Not permitted." });

  it("sees the test that counts", async () => {
    open({ known, route: ended("not_used_in_time") });
    await heading(PASSED);
    const place = await card();

    await expect(shownTimes()).resolves.toStrictEqual([LATER, AT]);
    expect(place.queryByRole("button")).toBeNull();
  });

  it("sees why a new one is needed, and who can do it", async () => {
    open({
      found: { unmet: [LOST] },
      known,
      route: ended("connection_changed"),
    });

    await heading(TITLE);
    const place = await card();

    expect(place.getByText(CHANGED_CONNECTION)).toBeTruthy();
    expect(
      place.getByText(/with the right “Check reply addresses”/),
    ).toBeTruthy();
  });

  it("can use a new one that somebody else accepted", async () => {
    const { sent } = open({
      found: { unmet: [UNUSED] },
      known,
      writes: [answers(live({ revision: 4 }))],
    });

    await heading(USE);
    press(USE);
    await waitFor(() => {
      expect(sent.map(({ path }) => path)).toStrictEqual([
        `${DETAILS}/activate`,
      ]);
    });
  });
});

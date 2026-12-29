// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  DonorPolicyBoundary,
  expectDocumentClick,
} from "./donor-policy-navigation-fixture";

import type { ReactNode } from "react";

import type {
  PublicWorkerFrame,
  PublicProjectFrame,
} from "../../../../packages/api/src/cms/public/frames";

const HOST = "site-a.example.org";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const WORKER = "00000000-0000-4000-8000-0000000000b1";
const FUND = "00000000-0000-4000-8000-0000000000c1";

interface FrameState {
  worker: PublicWorkerFrame | null;
  project: PublicProjectFrame | null;
  accepted: Set<string>;
  reads: unknown[][];
  asked: unknown[][];
}

const state: FrameState = {
  worker: null,
  project: null,
  accepted: new Set<string>(),
  reads: [],
  asked: [],
};

const readers = {
  readPublicWorkerFrame: async (...args: unknown[]) => {
    state.reads.push(["worker", ...args]);

    return state.worker;
  },
  readPublicProjectFrame: async (...args: unknown[]) => {
    state.reads.push(["project", ...args]);

    return state.project;
  },

  acceptedGivingTargets: async (...args: unknown[]) => {
    state.asked.push(args);

    return state.accepted;
  },
};

const { WorkerFrame, ProjectFrame } =
  await import("../../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/release-frames");

const PROPS = {
  readers,
  host: HOST,
  path: "/w-ok",
  releaseId: R1,
  pageTitle: "Serving in the hills",
};

const FRAME = {
  workerId: WORKER,
  photoAssetId: null,
  name: "Alias ok",
  tagline: "Water for every village",
  story: ["We dig wells.", "We train local teams."],
  updates: [
    {
      images: [],
      position: 0,
      title: "A new well",
      paragraphs: ["The well is finished.", "Thank you."],
      createdAt: "2026-12-01T10:00:00+00:00",
      timeZone: null,
    },
    {
      images: [],
      position: 1,
      title: null,
      paragraphs: ["Visit our site <a href=x>here</a>"],
      createdAt: "2026-11-20T10:00:00+00:00",
      timeZone: null,
    },
  ],
};

beforeEach(() => {
  state.worker = FRAME;
  state.project = { fundId: FUND, name: "Clean water", publicNote: "Wells." };
  state.accepted = new Set([WORKER, FUND]);
  state.reads = [];
  state.asked = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show(node: Promise<ReactNode>) {
  const rendered = await node;

  if (rendered === null) {
    return null;
  }

  return render(rendered, { wrapper: DonorPolicyBoundary });
}

describe("AL-2680 WP7 4e: the worker frame", () => {
  it("reads the frame by host, path and release ID and shows the name, tagline, story and updates, with no heading of the first rank", async () => {
    const view = await show(WorkerFrame(PROPS));
    assert.isNotNull(view);
    expect(state.reads).toEqual([["worker", HOST, "/w-ok", R1]]);
    const frame = screen.getByRole("region", { name: "Alias ok" });
    expect(frame.hasAttribute("data-release-section")).toBe(true);
    expect(
      within(frame).getByRole("heading", { level: 2, name: "Alias ok" }),
    ).toBeTruthy();

    for (const words of [
      "Water for every village",
      "We dig wells.",
      "We train local teams.",
      "The well is finished.",
      "Thank you.",
    ]) {
      expect(within(frame).getByText(words)).toBeTruthy();
    }

    expect(
      within(frame).getByRole("heading", { name: "A new well" }),
    ).toBeTruthy();
    expect(
      frame.querySelector('time[datetime="2026-12-01T10:00:00+00:00"]'),
    ).not.toBeNull();
    expect(view.container.querySelectorAll("h1")).toHaveLength(0);
  });

  it("draws the approved photo and update images directly from the media route", async () => {
    const [update] = FRAME.updates;
    assert.isDefined(update);
    state.worker = {
      ...FRAME,
      photoAssetId: R1,
      updates: [
        {
          ...update,
          images: [{ assetId: FUND, alt: "The new well" }],
        },
      ],
    };
    const view = await show(WorkerFrame(PROPS));
    assert.isNotNull(view);
    const images = [...view.container.querySelectorAll("img")];
    expect(
      images.map((image) => [
        image.getAttribute("src"),
        image.alt,
        image.loading || image.getAttribute("loading"),
      ]),
    ).toEqual([
      [`/api/media/${R1}?variant=w320`, "", "lazy"],
      [`/api/media/${FUND}?variant=w960`, "The new well", "lazy"],
    ]);
  });

  it("shows an update's text as text: the only link is Give, and no image or embed is drawn", async () => {
    const view = await show(WorkerFrame(PROPS));
    assert.isNotNull(view);
    expect(screen.getByText("Visit our site <a href=x>here</a>")).toBeTruthy();
    const links = view.container.querySelectorAll("a");
    expect([...links].map((link) => link.getAttribute("href"))).toEqual([
      `/checkout?missionary_id=${WORKER}`,
    ]);
    expect(
      view.container.querySelector("img, iframe, video, embed, object"),
    ).toBeNull();
  });

  it("offers Give to the worker by the ID the frame read, named for the worker, when checkout takes the gift", async () => {
    await show(WorkerFrame(PROPS));
    expect(state.asked).toEqual([[HOST, [{ missionary_id: WORKER }]]]);
    expectDocumentClick(screen.getByRole("link", { name: "Give to Alias ok" }));
    expect(
      screen
        .getByRole("link", { name: "Give to Alias ok" })
        .getAttribute("href"),
    ).toBe(`/checkout?missionary_id=${WORKER}`);
  });

  it("offers no Give when checkout would not take the gift now, and keeps the rest", async () => {
    state.accepted = new Set();
    const view = await show(WorkerFrame(PROPS));
    assert.isNotNull(view);
    expect(screen.getByText("We dig wells.")).toBeTruthy();
    expect(view.container.querySelectorAll("a")).toHaveLength(0);
  });

  it("names nobody when the frame has no name: a plain heading, and Give named for the page", async () => {
    state.worker = {
      workerId: WORKER,
      photoAssetId: null,
      name: null,
      tagline: null,
      story: [],
      updates: [],
    };
    const view = await show(WorkerFrame(PROPS));
    assert.isNotNull(view);
    expect(
      screen.getByRole("heading", { level: 2, name: "Support this work" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Give to Serving in the hills" })
        .getAttribute("href"),
    ).toBe(`/checkout?missionary_id=${WORKER}`);
    expect(view.container.textContent).not.toContain("Alias");
  });

  it("draws two updates of the same time as two, each by its own position, and an undated one without a date", async () => {
    const at = "2026-12-01T10:00:00+00:00";
    state.worker = {
      ...FRAME,
      updates: [
        {
          position: 0,
          images: [],
          title: "First",
          paragraphs: ["One."],
          createdAt: at,
          timeZone: null,
        },
        {
          position: 1,
          images: [],
          title: "Second",
          paragraphs: ["Two."],
          createdAt: at,
          timeZone: null,
        },
        {
          position: 2,
          images: [],
          title: "Undated",
          paragraphs: ["Three."],
          createdAt: null,
          timeZone: null,
        },
      ],
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const view = await show(WorkerFrame(PROPS));
      assert.isNotNull(view);
      const items = view.container.querySelectorAll("ol > li");
      expect(
        [...items].map((item) => item.querySelector("h4")?.textContent),
      ).toEqual(["First", "Second", "Undated"]);
      const undated = items[2];
      assert.isDefined(undated);
      expect(undated.querySelector("time")).toBeNull();
      expect(view.container.querySelectorAll("time")).toHaveLength(2);
      expect(errors.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    } finally {
      errors.mockRestore();
    }
  });

  describe("the day an update was posted", () => {
    const AT = "2026-12-21T20:00:00Z";

    const datesIn = async (...zones: (string | null)[]) => {
      state.worker = {
        ...FRAME,
        updates: zones.map((timeZone, position) => ({
          position,
          images: [],
          title: `Update ${position}`,
          paragraphs: ["Still here."],
          createdAt: AT,
          timeZone,
        })),
      };
      const view = await show(WorkerFrame(PROPS));
      assert.isNotNull(view);
      expect(screen.getAllByText("Still here.")).toHaveLength(zones.length);
      const times = [...view.container.querySelectorAll("time")];
      expect(times.map((time) => time.getAttribute("datetime"))).toEqual(
        zones.map(() => AT),
      );
      const shown = times.map((time) => time.textContent);
      cleanup();

      return shown;
    };

    it("is the day in the organization's time zone", async () => {
      await expect(datesIn("Asia/Bangkok")).resolves.toEqual([
        "December 22, 2026",
      ]);
    });

    it.each([
      ["no time zone", null],
      ["an empty time zone", ""],
      ["a time zone nobody knows", "Mars/Olympus_Mons"],
    ])(
      "is the UTC day for %s, and the frame still draws",
      async (_label, zone) => {
        await expect(datesIn(zone)).resolves.toEqual(["December 21, 2026"]);
      },
    );

    it("never carries one organization's time zone into the next frame drawn", async () => {
      await expect(datesIn("Asia/Bangkok")).resolves.toEqual([
        "December 22, 2026",
      ]);
      await expect(datesIn("America/Los_Angeles")).resolves.toEqual([
        "December 21, 2026",
      ]);
      await expect(datesIn("Asia/Bangkok", "UTC")).resolves.toEqual([
        "December 22, 2026",
        "December 21, 2026",
      ]);
    });
  });

  it("is left out, asking checkout nothing, when the frame reads nothing", async () => {
    state.worker = null;
    await expect(WorkerFrame(PROPS)).resolves.toBeNull();
    expect(state.asked).toEqual([]);
  });
});

describe("AL-2680 WP7 4e: the project frame", () => {
  const PROJECT = { ...PROPS, path: "/p-open", pageTitle: "Clean water" };

  it("reads the frame and shows the fund's name and note, and offers Give to the fund by its ID", async () => {
    await show(ProjectFrame(PROJECT));
    expect(state.reads).toEqual([["project", HOST, "/p-open", R1]]);
    expect(
      screen
        .getByRole("region", { name: "Clean water" })
        .hasAttribute("data-release-section"),
    ).toBe(true);
    expect(
      screen.getByRole("heading", { level: 2, name: "Clean water" }),
    ).toBeTruthy();
    expect(screen.getByText("Wells.")).toBeTruthy();
    expect(state.asked).toEqual([[HOST, [{ fund_id: FUND }]]]);
    expectDocumentClick(
      screen.getByRole("link", { name: "Give to Clean water" }),
    );
    expect(
      screen
        .getByRole("link", { name: "Give to Clean water" })
        .getAttribute("href"),
    ).toBe(`/checkout?fund_id=${FUND}`);
  });

  it("offers no Give when checkout would not take the gift now", async () => {
    state.accepted = new Set();
    const view = await show(ProjectFrame(PROJECT));
    assert.isNotNull(view);
    expect(screen.getByText("Clean water")).toBeTruthy();
    expect(view.container.querySelectorAll("a")).toHaveLength(0);
  });

  it("is left out, asking checkout nothing, when the frame reads nothing", async () => {
    state.project = null;
    await expect(ProjectFrame(PROJECT)).resolves.toBeNull();
    expect(state.asked).toEqual([]);
  });
});

test("the default frame reader asks for this host and release and renders nothing on refusal", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      calls.push(`${request.method} ${request.url} ${await request.text()}`);

      return Response.json([]);
    },
  );
  await expect(
    WorkerFrame({
      host: HOST,
      path: PROPS.path,
      releaseId: R1,
      pageTitle: PROPS.pageTitle,
    }),
  ).resolves.toBeNull();
  expect(calls).toEqual([
    `POST http://127.0.0.1:54321/rest/v1/rpc/read_public_worker_frame ${JSON.stringify({ p_host: HOST, p_path: PROPS.path, p_release_id: R1 })}`,
  ]);
});

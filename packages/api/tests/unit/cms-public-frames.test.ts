import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import { loadWithLimits } from "../fixtures/cms-capacity";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { entryAt } from "../fixtures/defined";
import {
  restorePublicCmsRpc,
  stubPublicCmsRpc,
} from "../fixtures/public-cms-rpc";
import type { PublicCmsRpc } from "../fixtures/public-cms-rpc";
import {
  plainUpdateParagraphs,
  readPublicProjectFrame,
  readPublicWorkerFrame,
} from "../../src/cms/public";

const R1 = "00000000-0000-4000-8000-0000000000a1";
const WORKER = "00000000-0000-4000-8000-0000000000b1";
const FUND = "00000000-0000-4000-8000-0000000000c1";
const HOST = "site-a.localhost:3168";

let state: PublicCmsRpc;

const doc = (content: unknown[]) => JSON.stringify({ type: "doc", content });

function text(value: string, marks?: unknown[]) {
  if (marks) {
    return { type: "text", text: value, marks };
  }

  return { type: "text", text: value };
}

const WORKER_ROW = {
  worker_id: WORKER,
  name: "Alias ok",
  tagline: "Serving in the hills",
  story: "First paragraph.\n\nSecond line\nwraps here.",
  updates: [
    {
      title: "Newest",
      content: doc([{ type: "paragraph", content: [text("A new well.")] }]),
      created_at: "2026-12-01T10:00:00+00:00",
    },
  ],
};

const PROJECT_ROW = {
  fund_id: FUND,
  name: "Clean water",
  public_note: "Wells for three villages.",
};

beforeEach(() => {
  state = stubPublicCmsRpc([WORKER_ROW]);
});

afterEach(restorePublicCmsRpc);

describe("readPublicWorkerFrame", () => {
  it.each([200, 240])(
    "shows a display name of %i characters",
    async (length) => {
      const name = "A".repeat(length);
      state.answer = { data: [{ ...WORKER_ROW, name }], error: null };

      await expect(
        readPublicWorkerFrame(HOST, "/w-ok", R1),
      ).resolves.toMatchObject({ name });
    },
  );

  it("reads the frame through read_public_worker_frame with the host, path and release ID, as plain text", async () => {
    await expect(readPublicWorkerFrame(HOST, "/w-ok", R1)).resolves.toEqual({
      workerId: WORKER,
      photoAssetId: null,
      name: "Alias ok",
      tagline: "Serving in the hills",
      story: ["First paragraph.", "Second line wraps here."],
      updates: [
        {
          position: 0,
          title: "Newest",
          paragraphs: ["A new well."],
          images: [],
          createdAt: "2026-12-01T10:00:00+00:00",
          timeZone: null,
        },
      ],
    });
    expect(state.calls).toEqual([
      {
        fn: "read_public_worker_frame",
        args: { p_host: HOST, p_path: "/w-ok", p_release_id: R1 },
      },
    ]);
  });

  it("projects the approved photo and nested custody images without carrying content URLs", async () => {
    const image = (src: unknown, alt?: unknown) => ({
      type: "image",
      attrs: { src, alt },
    });

    state.answer.data = [
      {
        ...WORKER_ROW,
        photo_asset_id: R1,
        updates: [
          {
            ...WORKER_ROW.updates[0],
            content: doc([
              {
                type: "paragraph",
                content: [
                  text("A new well."),
                  image(`/api/media/${WORKER}`, "The well"),
                  image(`/api/media/${FUND}`),
                  image(`/api/media/${R1.toUpperCase()}`),
                  image(`https://external.test/api/media/${FUND}`),
                  image(`/api/media/%2F${FUND}`),
                  image("/other/path"),
                  image(`/api/media/${R1}?redirect=outside`),
                ],
              },
            ]),
          },
        ],
      },
    ];
    await expect(
      readPublicWorkerFrame(HOST, "/w-ok", R1),
    ).resolves.toMatchObject({
      photoAssetId: R1,
      updates: [
        {
          paragraphs: ["A new well."],
          images: [
            { assetId: WORKER, alt: "The well" },
            { assetId: FUND, alt: "" },
          ],
        },
      ],
    });
    expect(state.calls).toHaveLength(1);
    state.answer.data = [{ ...WORKER_ROW, photo_asset_id: `/api/media/${R1}` }];
    await expect(
      readPublicWorkerFrame(HOST, "/w-ok", R1),
    ).resolves.toMatchObject({
      photoAssetId: null,
      name: "Alias ok",
    });
  });

  describe("worker update images", () => {
    async function readUpdates(...updates: string[][]) {
      state.answer.data = [
        {
          ...WORKER_ROW,
          updates: updates.map((alts) => ({
            ...WORKER_ROW.updates[0],
            content: doc([
              ...alts.map((alt) => ({
                type: "paragraph",
                content: [
                  {
                    type: "image",
                    attrs: { src: `/api/media/${WORKER}`, alt },
                  },
                ],
              })),
              { type: "paragraph", content: [text("After the images.")] },
            ]),
          })),
        },
      ];

      return (await readPublicWorkerFrame(HOST, "/w-ok", R1))?.updates;
    }

    it("keeps the first ten images of each update in document order", async () => {
      const labels = Array.from(
        { length: 11 },
        (_, index) => `Image ${index + 1}`,
      );

      const updates = await readUpdates(labels, ["Next update"]);
      expect(updates?.[0]?.images.map((image) => image.alt)).toEqual(
        labels.slice(0, 10),
      );
      expect(updates?.[0]?.paragraphs).toEqual(["After the images."]);
      expect(updates?.[1]?.images).toEqual([
        { assetId: WORKER, alt: "Next update" },
      ]);
    });

    it("cleans direction and control characters from an image's alternative text", async () => {
      const updates = await readUpdates(["River\u202Ebank\u0007path"]);
      expect(updates?.[0]?.images).toEqual([
        { assetId: WORKER, alt: "Riverbank path" },
      ]);
    });

    it("cuts a 600-code-point alternative at 500 complete code points", async () => {
      const prefix = `${"a".repeat(499)}🌱`;
      const updates = await readUpdates([prefix + "b".repeat(100)]);
      expect(updates?.[0]?.images).toEqual([{ assetId: WORKER, alt: prefix }]);
    });
  });

  it("a restricted worker's frame, the alias alone, reads as the alias and nothing else", async () => {
    state.answer = {
      data: [
        {
          worker_id: WORKER,
          name: "Alias restricted",
          tagline: null,
          story: null,
          updates: [],
        },
      ],
      error: null,
    };
    await expect(readPublicWorkerFrame(HOST, "/w-r", R1)).resolves.toEqual({
      workerId: WORKER,
      photoAssetId: null,
      name: "Alias restricted",
      tagline: null,
      story: [],
      updates: [],
    });
  });

  it.each<[string, unknown]>([
    ["no name", null],
    ["a name with a direction control", "Alias‮ok"],
    ["a name with a control character", "Alias\u0007ok"],
    ["a name past 240 characters", "A".repeat(241)],
    ["a blank name", "   "],
  ])("names nobody for %s", async (_label, name) => {
    state.answer = { data: [{ ...WORKER_ROW, name }], error: null };
    await expect(readPublicWorkerFrame(HOST, "/w-ok", R1)).resolves.toEqual(
      expect.objectContaining({ workerId: WORKER, name: null }),
    );
  });

  it.each<[string, { data: unknown; error: unknown }]>([
    ["no row: admission no longer answers", { data: [], error: null }],
    ["an error", { data: null, error: { message: "down" } }],
    ["an answer that is not a list", { data: WORKER_ROW, error: null }],
    ["two rows", { data: [WORKER_ROW, WORKER_ROW], error: null }],
    [
      "a worker ID that is not one",
      { data: [{ ...WORKER_ROW, worker_id: "w1" }], error: null },
    ],
    [
      "updates that are not a list",
      { data: [{ ...WORKER_ROW, updates: {} }], error: null },
    ],
    [
      "more than three updates",
      {
        data: [
          {
            ...WORKER_ROW,
            updates: [1, 2, 3, 4].map(() => WORKER_ROW.updates[0]),
          },
        ],
        error: null,
      },
    ],
  ])("is left out, so no Give is offered, on %s", async (_label, answer) => {
    state.answer = answer;
    await expect(readPublicWorkerFrame(HOST, "/w-ok", R1)).resolves.toBeNull();
  });

  it("keeps the frame and draws an update with no date without one", async () => {
    state.answer = {
      data: [
        {
          ...WORKER_ROW,
          updates: [
            WORKER_ROW.updates[0],
            { title: "Undated", content: "Still here.", created_at: null },
          ],
        },
      ],
      error: null,
    };
    const frame = await readPublicWorkerFrame(HOST, "/w-ok", R1);
    expect(frame?.name).toBe("Alias ok");
    expect(frame?.updates).toEqual([
      expect.objectContaining({ title: "Newest", position: 0 }),
      {
        position: 1,
        title: "Undated",
        paragraphs: ["Still here."],
        images: [],
        createdAt: null,
        timeZone: null,
      },
    ]);
  });

  it("carries each update's own time zone, and reads a missing, empty or malformed one as none without dropping the update", async () => {
    const zones = async (...values: unknown[]) => {
      state.answer.data = [
        {
          ...WORKER_ROW,
          updates: values.map((time_zone) => ({
            ...WORKER_ROW.updates[0],
            time_zone,
          })),
        },
      ];
      const frame = await readPublicWorkerFrame(HOST, "/w-ok", R1);

      return frame?.updates.map((update) => update.timeZone);
    };

    await expect(zones("Asia/Bangkok", "America/Los_Angeles")).resolves.toEqual(
      ["Asia/Bangkok", "America/Los_Angeles"],
    );
    await expect(zones(null, undefined, 7)).resolves.toEqual([
      null,
      null,
      null,
    ]);
  });

  it("keeps the frame and an update's other words when its stored document holds a child that is not an object", async () => {
    state.answer = {
      data: [
        {
          ...WORKER_ROW,
          updates: [
            {
              title: "Odd",
              content: JSON.stringify({
                type: "doc",
                content: [
                  null,
                  7,
                  {
                    type: "paragraph",
                    content: [null, text("Kept words."), "loose", []],
                  },
                ],
              }),
              created_at: "2026-12-01T10:00:00+00:00",
            },
          ],
        },
      ],
      error: null,
    };
    const frame = await readPublicWorkerFrame(HOST, "/w-ok", R1);
    expect(frame?.updates.map((update) => update.paragraphs)).toEqual([
      ["Kept words."],
    ]);
  });

  it.each<[string, unknown]>([
    ["not an object", "an update"],
    ["a title that is not text", { ...WORKER_ROW.updates[0], title: 7 }],
    ["text that is not text", { ...WORKER_ROW.updates[0], content: {} }],
    ["a date that is not text", { ...WORKER_ROW.updates[0], created_at: 7 }],
  ])(
    "passes over an update that is %s and keeps the frame and the other updates",
    async (_label, odd) => {
      state.answer = {
        data: [{ ...WORKER_ROW, updates: [odd, WORKER_ROW.updates[0]] }],
        error: null,
      };
      const frame = await readPublicWorkerFrame(HOST, "/w-ok", R1);
      expect(frame?.updates).toEqual([
        expect.objectContaining({ title: "Newest", position: 1 }),
      ]);
    },
  );

  it("gives each update its own position in the read's order, so two updates of the same time stay two", async () => {
    state.answer = {
      data: [
        {
          ...WORKER_ROW,
          updates: [
            { ...WORKER_ROW.updates[0], title: "One" },
            { ...WORKER_ROW.updates[0], title: "Two" },
          ],
        },
      ],
      error: null,
    };
    const frame = await readPublicWorkerFrame(HOST, "/w-ok", R1);
    expect(
      frame?.updates.map((update) => [update.position, update.title]),
    ).toEqual([
      [0, "One"],
      [1, "Two"],
    ]);
  });

  it("is left out when the read does not answer within admission's bound, and aborts the call", async () => {
    vi.useFakeTimers();
    state.stalled = true;
    const outcome = readPublicWorkerFrame(HOST, "/w-ok", R1);
    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(outcome).resolves.toBeNull();
    expect(entryAt(state.signals, 0).aborted).toBe(true);
  });
});

describe("readPublicProjectFrame", () => {
  beforeEach(() => {
    state.answer = { data: [PROJECT_ROW], error: null };
  });

  it("reads the fund's ID, name and public note through read_public_project_frame", async () => {
    await expect(readPublicProjectFrame(HOST, "/p-open", R1)).resolves.toEqual({
      fundId: FUND,
      name: "Clean water",
      publicNote: "Wells for three villages.",
    });
    expect(state.calls).toEqual([
      {
        fn: "read_public_project_frame",
        args: { p_host: HOST, p_path: "/p-open", p_release_id: R1 },
      },
    ]);
  });

  it("drops a note it cannot show and keeps the fund", async () => {
    state.answer = {
      data: [{ ...PROJECT_ROW, public_note: "Wells‮" }],
      error: null,
    };
    await expect(readPublicProjectFrame(HOST, "/p-open", R1)).resolves.toEqual({
      fundId: FUND,
      name: "Clean water",
      publicNote: null,
    });
  });

  it.each<[string, { data: unknown; error: unknown }]>([
    ["no row", { data: [], error: null }],
    ["an error", { data: null, error: { message: "down" } }],
    ["two rows", { data: [PROJECT_ROW, PROJECT_ROW], error: null }],
    [
      "a fund ID that is not one",
      { data: [{ ...PROJECT_ROW, fund_id: "f1" }], error: null },
    ],
    [
      "a name it cannot show",
      { data: [{ ...PROJECT_ROW, name: "Clean‮water" }], error: null },
    ],
  ])("is left out on %s", async (_label, answer) => {
    state.answer = answer;
    await expect(
      readPublicProjectFrame(HOST, "/p-open", R1),
    ).resolves.toBeNull();
  });
});

describe("an update's text is plain paragraphs: no link, image or embed", () => {
  it("keeps the words of a stored document and drops its links, images and embeds", () => {
    const content = doc([
      {
        type: "paragraph",
        content: [
          text("Visit "),
          text("our site", [
            { type: "link", attrs: { href: "https://evil.example/x" } },
          ]),
        ],
      },
      { type: "image", attrs: { src: "https://evil.example/x.png" } },
      { type: "youtube", attrs: { src: "https://evil.example/embed" } },
      {
        type: "paragraph",
        content: [text("Line"), { type: "hardBreak" }, text("two")],
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [text("One item")] }],
          },
        ],
      },
    ]);

    const paragraphs = plainUpdateParagraphs(content);
    expect(paragraphs).toEqual(["Visit our site", "Line two", "One item"]);
    expect(JSON.stringify(paragraphs)).not.toContain("evil.example");
  });

  it("keeps the words of older HTML, decodes its entities, and drops its tags, scripts and styles", () => {
    const paragraphs = plainUpdateParagraphs(
      '<p>Hello &amp; welcome&nbsp;&#8212; friends</p><p><a href="https://evil.example">click</a><img src="x" onerror="alert(1)"></p><script>alert(2)</script><style>p{}</style><iframe src="https://evil.example"></iframe><p>&lt;b&gt;as text&lt;/b&gt;</p>',
    );

    expect(paragraphs).toEqual([
      "Hello & welcome — friends",
      "click",
      "<b>as text</b>",
    ]);
    expect(JSON.stringify(paragraphs)).not.toMatch(/evil\.example|alert/);
  });

  it("keeps a comparison sign in plain text: a < or > that opens no tag stays, and a tag still goes", () => {
    expect(
      plainUpdateParagraphs("We need < 20 volunteers and > 3 trucks."),
    ).toEqual(["We need < 20 volunteers and > 3 trucks."]);
    expect(plainUpdateParagraphs("Thank you <3 and 2<5")).toEqual([
      "Thank you <3 and 2<5",
    ]);
    expect(
      plainUpdateParagraphs(
        'Hello <b>bold</b> <i class="x">friends</i><!-- a note --> <img src=x onerror=alert(1)',
      ),
    ).toEqual(["Hello bold friends"]);
  });

  it("splits plain text on blank lines and drops control and direction characters", () => {
    expect(
      plainUpdateParagraphs("Just‮ words.\r\n\r\nMore\tthan\u0007 one."),
    ).toEqual(["Just words.", "More than one."]);
  });

  it.each([null, "", "   ", "<p></p>", doc([])])(
    "has no paragraph for %j",
    (content) => {
      expect(plainUpdateParagraphs(content)).toEqual([]);
    },
  );
});

test("applies each public text limit independently and counts whole characters", async () => {
  const { readPublicWorkerFrame: worker, readPublicProjectFrame: project } =
    await loadWithLimits(
      [
        ["public.workerNameCharacters", 4],
        ["public.taglineCharacters", 5],
        ["public.updateTitleCharacters", 6],
        ["public.projectNameCharacters", 7],
        ["public.projectNoteCharacters", 8],
      ],
      () => import("../../src/cms/public/frames"),
    );

  const showWorker = (suffix: string) => {
    state.answer.data = [
      {
        ...WORKER_ROW,
        name: `Jo 🌱${suffix}`,
        tagline: `Serve${suffix}`,
        updates: [{ ...WORKER_ROW.updates[0], title: `Newest${suffix}` }],
      },
    ];

    return worker(HOST, "/w-ok", R1);
  };

  await expect(showWorker("")).resolves.toMatchObject({
    name: "Jo 🌱",
    tagline: "Serve",
    updates: [{ title: "Newest" }],
  });
  await expect(showWorker("!")).resolves.toMatchObject({
    name: null,
    tagline: null,
    updates: [{ title: null }],
  });

  const showProject = (name: string, note: string) => {
    state.answer.data = [{ ...PROJECT_ROW, name, public_note: note }];

    return project(HOST, "/p-ok", R1);
  };

  await expect(showProject("Library", "New site")).resolves.toMatchObject({
    name: "Library",
    publicNote: "New site",
  });
  await expect(showProject("Library", "New site!")).resolves.toMatchObject({
    publicNote: null,
  });
  await expect(showProject("Library!", "New site")).resolves.toBeNull();
});

test("keeps a live project page with its name while the limit for project names is broken", async () => {
  const { readPublicProjectFrame: project } = await loadWithLimits(
    [["public.projectNameCharacters", 0]],
    () => import("../../src/cms/public/frames"),
  );

  const show = (name: string) => {
    state.answer.data = [{ ...PROJECT_ROW, name }];

    return project(HOST, "/p-ok", R1);
  };

  await expect(show("N".repeat(160))).resolves.toMatchObject({
    name: "N".repeat(160),
  });
  await expect(show("N".repeat(161))).resolves.toBeNull();
});

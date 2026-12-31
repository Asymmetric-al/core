// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { JSDOM } from "jsdom";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { hasUnsavedWork } from "../../../../packages/database/unsaved-work";
import {
  checkSessionPerson,
  resumeHeldDocument,
} from "../../../../packages/database/document-scope";
import {
  endSessionHold,
  forgetUnconfirmedChange,
  hasUnconfirmedChange,
  isSessionHeld,
  registerSessionHolder,
} from "../../../../packages/database/session-hold";
import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  FileAnswer,
  ImportAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { FILE_STATE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { openUploadScope, readFile } from "./file-fixture";
import { NO_OUTCOMES, importWith, PREPARED } from "./review-page-fixture";
import { answerSave } from "./draft-saves-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

declare const jsdom: JSDOM;

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const UPLOAD = "1c9f2f9e-0b1c-4a0e-8f5d-6f1f1b2f3a44";
const SIZE = PART_BYTES * 3 + 5;

const DRAFT: ImportAnswer = {
  id: ID,
  hidden: false,
  startedBy: "Grace Field",
  history: [],
  rebuilt: null,
  followOnly: false,
  name: "People import",
  kind: "People import",
  status: { code: "draft", label: "Draft" },
  revision: 3,
  confirmed: false,
  check: null,
  groups: [],
  plan: null,
  outcomes: NO_OUTCOMES,
  whatChanged: null,
  accessEnds: null,
  end: null,
  confirmUnchecked: false,
  leftOut: [],
  notWritten: [],
  cannotConfirm: null,
  confirmNote: null,
  confirm: null,
  notice: null,
  prepared: {
    file: null,
    mapping: null,
    picked: null,
    fields: [],
    lockedFields: [],
  },
};

const withFile = (
  changes: Partial<FileAnswer> = {},
  view: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  ...DRAFT,
  status: { code: "checking_file", label: "Checking file" },
  revision: 4,
  prepared: {
    file: readFile(changes),
    mapping: null,
    fields: [],
    picked: null,
    lockedFields: [],
  },
  ...view,
});

const WAITING = {
  state: "waiting",
  advice: FILE_STATE_WORDS.waiting,
  separator: null,
  summary: null,
} as const;

const refuse = (code: OutcomeCode) => {
  const { reason, nextStep, status } = OUTCOMES[code];

  return Response.json({ error: reason, code, nextStep }, { status });
};

const startOf = z.object({
  operationId: z.guid(),
  expectedRevision: z.number(),
  fileName: z.string(),
  sizeBytes: z.number(),
});

const sentPart = z.object({ byteLength: z.number() });

interface Asked {
  readonly address: string;
  readonly from: number | undefined;
  readonly body: string;
  readonly bytes: number;
}

type Reply = () => Response | Promise<Response>;

let view: ImportAnswer;
let received: number;
let arrived: number;
let next: Map<string, Reply[]>;
let asked: Asked[];
let spoken: string[];
let observer: MutationObserver;

const STORE =
  "http://127.0.0.1:54321/storage/v1/object/upload/sign/staff-import-files";

const urlOf = (input: Parameters<typeof fetch>[0]) =>
  new URL(
    input instanceof Request ? input.url : input,
    "https://core.example.test",
  );

const placeAt = (from: number) => ({
  address: `${STORE}/tenant/file/part-${from}?token=signed`,
  byteLength: Math.min(PART_BYTES, SIZE - from),
});

const answerAt = (nextPart: ReturnType<typeof placeAt> | null) =>
  Response.json({
    importId: ID,
    revision: received === SIZE ? 4 : 3,
    uploadId: UPLOAD,
    receivedBytes: received,
    finished: received === SIZE,
    nextPart: received === SIZE ? null : nextPart,
  });

const uploaded = () => answerAt(null);

const takeArrived = () => {
  received = arrived;

  if (received === SIZE) {
    view = withFile(WAITING);
  }

  return answerAt(placeAt(received));
};

const storePart = (body: BodyInit | null | undefined) => {
  arrived = received + sentPart.parse(body).byteLength;

  return new Response(null, { status: 200 });
};

const once = (address: string, ...replies: Reply[]) => {
  next.set(address, replies);
};

const always = (address: string, reply: Reply) => {
  once(address, ...Array.from({ length: 100 }, () => reply));
};

const broken = () => new Response(null, { status: 503 });

const says = (text: string) => spoken.filter((each) => each.startsWith(text));

const offline = () => {
  throw new Error("offline");
};

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const fileStep = (hidden: boolean) => (
  <NuqsTestingAdapter>
    <QueryClientProvider client={new QueryClient()}>
      <ImportSteps importId={ID} hidden={hidden} />
    </QueryClientProvider>
  </NuqsTestingAdapter>
);

const open = async (hidden = false) => {
  render(fileStep(hidden));
  await pass();
};

const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass();
};

const give = async (size = SIZE, name = "families.csv") => {
  await giveFile(new File([new Uint8Array(size)], name));
};

const giveFile = async (file: File) => {
  const input = document.querySelector('input[type="file"]');
  fireEvent.change(input ?? document.body, { target: { files: [file] } });
  await pass();
};

const requests = (address: string) =>
  asked.filter((request) => request.address === address);

const operations = () =>
  requests("POST file").map(
    ({ body }) => startOf.parse(JSON.parse(body)).operationId,
  );

const heading = (name: string) => screen.queryByRole("heading", { name });

beforeEach(async () => {
  jsdom.cookieJar.setCookieSync("asym-session=signal; path=/", document.URL);
  await openUploadScope();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  view = DRAFT;
  received = 0;
  arrived = 0;
  next = new Map();
  asked = [];
  spoken = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = urlOf(input);

    const part = /\/upload\/sign\/.*\/part-(\d+)$/.exec(url.pathname)?.[1];

    const place =
      part === undefined
        ? (url.pathname.split(ID).at(-1)?.slice(1) ?? "")
        : "part";

    const address = `${init?.method ?? "GET"} ${place}`.trim();

    asked.push({
      address,
      from: part === undefined ? undefined : Number(part),
      body: z.string().catch("").parse(init?.body),
      bytes: sentPart.safeParse(init?.body).data?.byteLength ?? 0,
    });

    if (
      address === "GET file" &&
      (url.searchParams.get("fileId") !== view.prepared?.file?.id ||
        Number(url.searchParams.get("expectedRevision")) !== view.revision)
    ) {
      return refuse("changed_elsewhere");
    }

    const reply = next.get(address)?.shift();

    if (reply !== undefined) {
      return await reply();
    }

    switch (address) {
      case "GET": {
        return Response.json(view);
      }

      case "PATCH header-row": {
        const { response, view: saved } = answerSave(
          view,
          place,
          z.string().parse(init?.body),
        );

        view = saved;

        return response;
      }

      case "POST file": {
        return uploaded();
      }

      case "PUT file": {
        return takeArrived();
      }

      case "PUT part": {
        return storePart(init?.body);
      }

      case "GET file": {
        return Response.json({
          separator: url.searchParams.get("separator") ?? ",",
          rows: [
            { row: 1, cells: ["Export of 1 May"], count: 1 },
            { row: 2, cells: ["First name", "Email"], count: 2 },
          ],
        });
      }

      default: {
        return Response.json({ importId: ID, revision: view.revision });
      }
    }
  });
  observer = new MutationObserver(() => {
    const text = document.querySelector('[aria-live="polite"]')?.textContent;

    if (text && text !== spoken.at(-1)) {
      spoken.push(text);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2558 before a file is chosen", () => {
  it("says which types it takes, and the limit of the published profile", async () => {
    await open();

    expect(
      screen.getByText("CSV, TSV, text or Excel (.xlsx) files"),
    ).toBeDefined();
    expect(
      screen.getByText(
        "Up to 2 GB. Excel files up to 50 MB. Up to 100,000 rows below the header row.",
      ),
    ).toBeDefined();
  });

  it.each([
    [
      "people.pdf",
      "We can't read this type of file. Choose a CSV, TSV, text or Excel (.xlsx) file.",
    ],
    ...["people.xls", "People.XLSM", "people.ods"].map(
      (name) =>
        [
          name,
          "We can't read this kind of spreadsheet file. Save it as .xlsx.",
        ] as const,
    ),
  ] as const)(
    "refuses %s with its own next step, and sends nothing",
    async (name, sentence) => {
      await open();
      await give(10, name);

      expect(screen.getByText(sentence)).toBeDefined();
      expect(requests("POST file")).toEqual([]);
    },
  );

  it.each([
    ["gifts.csv", 2_400_000_000, /^This file is 2\.4 GB\. The limit is 2 GB\./],
    ["gifts.xlsx", 50_000_001, /^This file is 50\.1 MB\. The limit is 50 MB\./],
  ])(
    "refuses %s over its limit with both sizes, and sends nothing",
    async (name, size, sentence) => {
      await open();

      const file = new File(["a"], name);
      Object.defineProperty(file, "size", { value: size });
      fireEvent.change(
        document.querySelector('input[type="file"]') ?? document.body,
        { target: { files: [file] } },
      );
      await pass();

      expect(screen.getByText(sentence)).toBeDefined();
      expect(requests("POST file")).toEqual([]);
    },
  );

  it("sends an Excel file of exactly 50 MB", async () => {
    await open();

    const file = new File(["a"], "gifts.xlsx");
    Object.defineProperty(file, "size", { value: 50_000_000 });
    await giveFile(file);

    const [sent, ...others] = requests("POST file");

    expect(others).toEqual([]);
    expect(JSON.parse(sent?.body ?? "{}")).toMatchObject({
      fileName: "gifts.xlsx",
      sizeBytes: 50_000_000,
    });
  });
});

describe("#2558 two files at once", () => {
  it("says that it takes one file, not that it can't read the type", async () => {
    await open();

    const files = ["one.csv", "two.csv"].map(
      (name) => new File(["Name\nAna"], name),
    );

    fireEvent.change(
      document.querySelector('input[type="file"]') ?? document.body,
      { target: { files } },
    );
    await pass();

    expect(screen.getByText("We take one file at a time.")).toBeDefined();
    expect(screen.queryByText(/^We can't read this type/)).toBeNull();
  });
});

describe("#2558 a session hold while sending", () => {
  let release: () => void;

  beforeEach(() => {
    release = registerSessionHolder({
      cover: () => undefined,
      wipe: endSessionHold,
    });
  });

  const expire = () => {
    expect(hasUnsavedWork()).toBe(true);
    jsdom.cookieJar.setCookieSync(
      `asym-session-end=expired.signal.${Date.now()}; path=/`,
      document.URL,
    );
  };

  const signIn = () => {
    jsdom.cookieJar.setCookieSync(
      "asym-session-end=; max-age=0; path=/",
      document.URL,
    );
    expect(resumeHeldDocument("signal")).toBe(true);
  };

  afterEach(() => {
    jsdom.cookieJar.setCookieSync(
      "asym-session-end=; max-age=0; path=/",
      document.URL,
    );
    release();
    forgetUnconfirmedChange();
  });

  const resume = async () => {
    expect(hasUnconfirmedChange()).toBe(true);
    expect(hasUnsavedWork()).toBe(true);
    expect(
      screen.getAllByText("You're signed out. Sign in again.").length,
    ).toBeGreaterThan(0);
    await press("Continue sending");
    expect(requests("POST file")).toHaveLength(1);
    expect(requests("PUT file")[1]?.body).toBe(
      JSON.stringify({ uploadId: UPLOAD }),
    );
    expect(heading("Your file")).not.toBeNull();
  };

  it.each(["while covered", "after return", "before the cover appears"])(
    "starts no PUT when a local read ends %s",
    async (when) => {
      const read = Promise.withResolvers<ArrayBuffer>();
      const file = new File([new Uint8Array(SIZE)], "people.csv");
      const first = file.slice(0, PART_BYTES);
      vi.spyOn(first, "arrayBuffer").mockReturnValue(read.promise);
      vi.spyOn(file, "slice").mockReturnValueOnce(first);
      await open();
      await giveFile(file);
      expire();

      if (when !== "before the cover appears") {
        checkSessionPerson();
      }

      expect(isSessionHeld()).toBe(when !== "before the cover appears");

      if (when === "after return") {
        signIn();
      }

      read.resolve(new ArrayBuffer(PART_BYTES));
      await pass(1000);
      expect(requests("PUT part")).toHaveLength(0);
      expect(requests("PUT file")).toHaveLength(1);

      if (when !== "after return") {
        signIn();
      }

      await resume();
    },
  );

  const restoreDuringUpload = async (withHold: boolean, hiddenMs = 0) => {
    const pending = Promise.withResolvers<Response>();
    const page = fileStep(false);
    const { rerender } = render(<Activity mode="visible">{page}</Activity>);
    await pass();
    once("PUT part", async () => await pending.promise);
    await give();
    expect(requests("PUT part")).toHaveLength(1);

    if (withHold) {
      expire();
      checkSessionPerson();
      signIn();
    }

    rerender(<Activity mode="hidden">{page}</Activity>);

    if (hiddenMs > 0) {
      await pass(hiddenMs);
    }

    rerender(<Activity mode="visible">{page}</Activity>);
    await pass();
    pending.resolve(broken());
    await pass(2000);
  };

  it("waits for Continue sending when a held upload returns with the page", async () => {
    await restoreDuringUpload(true);
    expect(requests("POST file")).toHaveLength(1);
    expect(requests("PUT file")).toHaveLength(1);
    expect(requests("PUT part")).toHaveLength(1);
    await resume();
  });

  it("does not repeat a held write when the hidden page has dropped its query", async () => {
    await restoreDuringUpload(true, 50);
    expect(requests("POST file")).toHaveLength(1);
    expect(requests("PUT file")).toHaveLength(1);
    expect(requests("PUT part")).toHaveLength(1);
  });

  it("recovers the same upload when the page returns without a hold", async () => {
    await restoreDuringUpload(false);
    expect(requests("POST file")).toHaveLength(1);
    expect(requests("PUT file")[1]?.body).toBe(
      JSON.stringify({ uploadId: UPLOAD }),
    );
    expect(requests("PUT part").map(({ from }) => from)).toEqual([
      0,
      0,
      PART_BYTES,
      PART_BYTES * 2,
      PART_BYTES * 3,
    ]);
    expect(received).toBe(SIZE);
    expect(heading("Your file")).not.toBeNull();
  });

  it.each(["a retry timer", "a PUT already in flight"])(
    "does not write again after signing back in during %s",
    async (when) => {
      const pending = Promise.withResolvers<Response>();
      await open();

      if (when === "a retry timer") {
        once("PUT file", offline);
      } else {
        once("PUT part", async () => await pending.promise);
      }

      await give();
      expire();
      checkSessionPerson();
      signIn();
      pending.resolve(broken());
      await pass(2000);
      expect(requests("PUT file")).toHaveLength(1);
      expect(requests("PUT part")).toHaveLength(
        when === "a retry timer" ? 0 : 1,
      );
      await resume();
    },
  );
});

describe("#2558 sending a file", () => {
  it("sends the exact adjacent parts, replay and short tail", async () => {
    const first = new Uint8Array(PART_BYTES).fill(11);
    const second = new Uint8Array(PART_BYTES).fill(37);
    const third = new Uint8Array(PART_BYTES).fill(83);
    const tail = Uint8Array.of(1, 3, 5, 7, 9);
    const expected = [first, second, second, third, tail];
    const matches: boolean[] = [];
    const fetched = vi.mocked(globalThis.fetch);
    const reply = fetched.getMockImplementation();

    fetched.mockImplementation(async (input, init) => {
      if (urlOf(input).href.startsWith(STORE)) {
        const bytes = init?.body;
        const wanted = expected[matches.length];
        matches.push(
          bytes instanceof ArrayBuffer &&
            wanted !== undefined &&
            Buffer.compare(new Uint8Array(bytes), wanted) === 0,
        );

        if (matches.length === 2) {
          return broken();
        }
      }

      return (await reply?.(input, init)) ?? broken();
    });
    await open();
    await giveFile(new File([first, second, third, tail], "people.csv"));
    await pass(2000);

    expect(matches).toEqual([true, true, true, true, true]);
    expect(heading("Your file")).not.toBeNull();
  });

  it("sends it in parts, one after the other, and shows the import when it is whole", async () => {
    await open();
    await give();

    expect(
      requests("PUT part").map(({ from, bytes }) => [from, bytes]),
    ).toEqual([
      [0, 4_194_304],
      [PART_BYTES, 4_194_304],
      [PART_BYTES * 2, 4_194_304],
      [PART_BYTES * 3, 5],
    ]);
    expect(requests("POST file")).toHaveLength(1);
    expect(requests("PUT file").map(({ body }) => body)).toEqual(
      Array.from({ length: 5 }, () => JSON.stringify({ uploadId: UPLOAD })),
    );
    expect(
      asked.filter(({ address, bytes }) => address !== "PUT part" && bytes > 0),
    ).toEqual([]);
    expect(document.documentElement.innerHTML).not.toContain("token=");
    expect(
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage),
      ]),
    ).not.toContain("token=");
    expect(heading("Your file")).not.toBeNull();
    expect(screen.getByText(FILE_STATE_WORDS.waiting.happened)).toBeDefined();
  });

  it("shows how much Core has counted, not what was handed to the store", async () => {
    const waits = Promise.withResolvers<Response>();
    await open();
    once("PUT file", takeArrived, takeArrived, async () => await waits.promise);
    await give();

    const bar = screen.getByRole("progressbar", { name: "Sending your file" });
    expect(requests("PUT part")).toHaveLength(2);
    expect(bar.getAttribute("aria-valuenow")).toBe("33");
    expect(
      screen.getByText(
        "4.2 MB of 12.6 MB sent. Stay on this step until your file has arrived.",
      ),
    ).toBeDefined();
    waits.resolve(takeArrived());
    await pass();
    expect(heading("Your file")).not.toBeNull();
  });

  it("goes on from the last byte that arrived, by itself, and says so once", async () => {
    await open();
    once("PUT part", () => {
      arrived = PART_BYTES;

      return offline();
    });
    once("PUT file", takeArrived, offline, offline);
    await give();
    expect(screen.getByText(/^We can't send right now\./)).toBeDefined();
    await pass(10_000);

    expect(requests("PUT part").map(({ from }) => from)).toEqual([
      0,
      PART_BYTES,
      PART_BYTES * 2,
      PART_BYTES * 3,
    ]);
    expect(new Set(operations()).size).toBe(1);
    expect(
      spoken.filter((text) => text.startsWith("We can't send right now")),
    ).toHaveLength(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it("waits while the device is offline, and goes on when it is back", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await open();
    once("PUT part", offline);
    once("PUT file", takeArrived, offline);
    await give();
    await pass(600_000);
    expect(requests("PUT file")).toHaveLength(2);

    online.mockReturnValue(true);
    globalThis.dispatchEvent(new Event("online"));
    await pass();
    expect(heading("Your file")).not.toBeNull();
  });

  it("offers to go on after too long a break, with the same session", async () => {
    await open();
    once("PUT part", offline);
    once("PUT file", takeArrived, ...Array.from({ length: 7 }, () => offline));
    await give();
    await pass(60_000);

    expect(
      screen.getAllByText(/^We couldn't send your file for a while/),
    ).not.toEqual([]);
    await press("Continue sending");
    await pass(1000);
    expect(new Set(operations()).size).toBe(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it.each([
    ["our own", () => refuse("sign_in_needed")],
    [
      "an ended session",
      () =>
        Response.json(
          { code: "SESSION_EXPIRED", error: "Sign in again." },
          { status: 401 },
        ),
    ],
    [
      "a missing session",
      () =>
        Response.json(
          {
            code: "SESSION_REQUIRED",
            error: "A Supabase session is required.",
          },
          { status: 401 },
        ),
    ],
    [
      "no person",
      () => Response.json({ error: "Unauthorized" }, { status: 401 }),
    ],
  ])(
    "keeps the session of a person who has to sign in again, told by %s",
    async (_name, answer) => {
      await open();
      once("PUT file", answer);
      await give();

      expect(
        screen.getByText("You're signed out. Sign in again."),
      ).toBeDefined();
      expect(hasUnsavedWork()).toBe(true);
      await press("Continue sending");
      expect(new Set(operations()).size).toBe(1);
      expect(heading("Your file")).not.toBeNull();
      expect(hasUnsavedWork()).toBe(false);
    },
  );

  it("keeps the session after a refusal it doesn't know, and doesn't try it again", async () => {
    await open();
    once("PUT file", () =>
      Response.json({ error: "Too many requests" }, { status: 429 }),
    );
    await give();

    expect(screen.getByText("We couldn't do this.")).toBeDefined();
    expect(says("We can't send right now")).toEqual([]);
    await press("Continue sending");
    expect(new Set(operations()).size).toBe(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it("gives up when only the parts fail, and says so once", async () => {
    await open();
    always("PUT part", broken);
    await give();
    await pass(120_000);

    expect(requests("PUT part")).toHaveLength(7);
    expect(
      screen.getAllByText(/^We couldn't send your file for a while\./),
    ).not.toEqual([]);
    expect(says("We can't send right now.")).toHaveLength(1);
    expect(says("Sending goes on.")).toEqual([]);
  });

  it.each([
    ["no place is given", "PUT file", uploaded],
    [
      "the store says yes and Core counts nothing",
      "PUT part",
      () => new Response(null, { status: 200 }),
    ],
  ])("gives up when %s", async (_, address, reply) => {
    await open();
    always(address, reply);
    await give();
    await pass(120_000);

    expect(requests(address)).toHaveLength(7);
    expect(
      screen.getAllByText(/^We couldn't send your file for a while\./),
    ).not.toEqual([]);
  });

  it.each([400, 403, 409, 413, 500])(
    "asks Core what arrived after the store said %i, and sends nothing twice",
    async (status) => {
      await open();
      once("PUT part", () => {
        arrived = PART_BYTES;

        return new Response(null, { status });
      });
      await give();

      expect(requests("PUT part").map(({ from }) => from)).toEqual([
        0,
        PART_BYTES,
        PART_BYTES * 2,
        PART_BYTES * 3,
      ]);
      expect(says("We can't send right now")).toEqual([]);
      expect(heading("Your file")).not.toBeNull();
    },
  );

  it.each([
    ["another host", "https://elsewhere.example/storage/v1/object/upload/sign"],
    ["another path", "http://127.0.0.1:54321/storage/v1/object/public"],
  ])("sends no byte to an address on %s", async (_, start) => {
    await open();
    once("PUT file", () =>
      answerAt({
        address: `${start}/staff-import-files/tenant/file/part-0?token=signed`,
        byteLength: PART_BYTES,
      }),
    );
    await give();

    expect(asked.filter(({ bytes }) => bytes > 0)).toEqual([]);
    expect(screen.getByText("We couldn't do this.")).toBeDefined();
    expect(requests("PUT file")).toHaveLength(1);
    await press("Continue sending");
    expect(heading("Your file")).not.toBeNull();
  });

  it("lets a slow part run for a quarter of an hour, and then asks again", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const late = new AbortController();
      setTimeout(() => {
        late.abort();
      }, milliseconds);

      return late.signal;
    });
    const fetched = vi.mocked(globalThis.fetch);
    const reply = fetched.getMockImplementation();
    let slow = 1;
    fetched.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();

      if (!url.startsWith(STORE) || slow === 0) {
        return (await reply?.(input, init)) ?? broken();
      }

      slow -= 1;

      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("late", "TimeoutError"));
        });
      });
    });
    await open();
    await give();
    await pass(890_000);
    expect(requests("PUT file")).toHaveLength(1);

    await pass(20_000);
    expect(requests("PUT part")).toHaveLength(4);
    expect(heading("Your file")).not.toBeNull();
  });

  it("gives up when Core's count goes back and forth", async () => {
    let asks = 0;
    await open();
    always("PUT file", () => {
      asks += 1;
      received = asks % 2 === 0 ? PART_BYTES : 0;

      return answerAt(placeAt(received));
    });
    await give();
    await pass(120_000);

    expect(requests("PUT part").length).toBeLessThan(10);
    expect(
      screen.getAllByText(/^We couldn't send your file for a while\./),
    ).not.toEqual([]);
  });

  it("begins a new upload for another file of the same name and size", async () => {
    once("PUT part", async () => await new Promise<Response>(() => {}));
    await open();
    await give();
    await give();

    expect(requests("DELETE file")).toHaveLength(1);
    expect(new Set(operations()).size).toBe(2);
  });

  it("sends nothing for an answer that comes after Cancel", async () => {
    const late = Promise.withResolvers<Response>();
    once("PUT file", async () => await late.promise);
    await open();
    await give();
    await press("Cancel");
    late.resolve(takeArrived());
    await pass(5000);

    expect(requests("PUT part")).toEqual([]);
    expect(requests("PUT file")).toHaveLength(1);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("goes on when the store is back after two failures", async () => {
    await open();
    once("PUT part", broken, broken);
    await give();
    await pass(10_000);

    expect(says("We can't send right now.")).toHaveLength(1);
    expect(says("Sending goes on.")).toHaveLength(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it.each(["a read error", "a short part"])(
    "asks for the file again after %s",
    async (reason) => {
      const file = new File([new Uint8Array(SIZE)], "families.csv");
      const whole = file.slice.bind(file);
      vi.spyOn(file, "slice").mockImplementation((from, to) => {
        const part = whole(from, to);

        if (from !== 0 && reason === "a short part") {
          return part.slice(0, part.size - 1);
        }

        if (from !== 0) {
          vi.spyOn(part, "arrayBuffer").mockRejectedValue(
            new DOMException("changed", "NotReadableError"),
          );
        }

        return part;
      });
      await open();
      await giveFile(file);
      await pass(10_000);

      expect(
        screen.getAllByText(
          "We can't read this file any more. Choose it again.",
        ),
      ).not.toEqual([]);
      expect(requests("PUT part")).toHaveLength(1);
      expect(requests("DELETE file")).toHaveLength(1);
      expect(says("We can't send right now")).toEqual([]);
      expect(
        screen.queryByRole("button", { name: "Continue sending" }),
      ).toBeNull();
    },
  );

  it.each([
    "file_incomplete",
    "changed_elsewhere",
    "upload_out_of_date",
  ] as const)(
    "begins again when the server gave the upload up with %s",
    async (code) => {
      await open();
      once("PUT file", () => refuse(code));
      await give();
      expect(
        screen.queryByRole("button", { name: "Continue sending" }),
      ).toBeNull();
      await press("Send it again from the start");

      expect(new Set(operations()).size).toBe(2);
    },
  );

  it("offers no second try for a file that is too large", async () => {
    await open();
    once("PUT file", () => refuse("file_too_large"));
    await give();

    expect(
      screen.getByText(/^This file is larger than we can take\./),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
  });

  it("shows the file that arrived before Cancel, and says so", async () => {
    once("PUT part", async () => await new Promise<Response>(() => {}));
    once("DELETE file", () => {
      view = withFile({ ...WAITING, name: "families.csv" });

      return refuse("changed_elsewhere");
    });
    await open();
    await give();
    await press("Cancel");
    await pass();

    expect(heading("Your file")).not.toBeNull();
    expect(screen.getByText("families.csv")).toBeDefined();
    expect(
      screen.getByText("Your file had already arrived when you stopped it."),
    ).toBeDefined();
  });

  it("speaks of the stopped sending until the next save", async () => {
    const columns = {
      headerRow: 1,
      separator: "," as const,
      sheet: null,
      confirmed: false,
      columns: [],
    };

    await open();
    once("PUT file", () => {
      view = withFile();

      return refuse("changed_elsewhere");
    });
    await give();
    expect(screen.getByText(/^This import changed, so we/)).toBeDefined();

    once("POST header-row", () => {
      view = withFile(
        {},
        {
          revision: 5,
          prepared: {
            file: readFile(),
            mapping: columns,
            fields: [],
            picked: null,
            lockedFields: [],
          },
        },
      );

      return Response.json({ importId: ID, revision: 5 });
    });
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await press("Use this row");
    expect(heading("Confirm your columns")).not.toBeNull();
    expect(screen.queryByText(/^This import changed, so we/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^File/ }));
    await pass();
    expect(screen.queryByText(/^This import changed, so we/)).toBeNull();
  });

  it("stops on Cancel, tells the server and keeps the focus", async () => {
    once("PUT part", async () => await new Promise<Response>(() => {}));
    await open();
    await give();
    await press("Cancel");

    expect(requests("DELETE file")).toHaveLength(1);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Choose a file" }),
    );
    await pass(3000);
    expect(spoken).toContain("We stopped sending your file.");
    expect(requests("PUT part")).toHaveLength(1);
  });

  it("gives the first file up when another one is chosen meanwhile", async () => {
    once("PUT part", async () => await new Promise<Response>(() => {}));
    await open();
    await give();
    await give(SIZE, "others.csv");

    expect(requests("DELETE file")).toHaveLength(1);
    expect(new Set(operations()).size).toBe(2);
    expect(heading("Your file")).not.toBeNull();
  });

  it("says why it stopped when the import got another file meanwhile", async () => {
    await open();
    once("PUT file", () => {
      view = withFile({ name: "from a colleague.csv" });

      return refuse("changed_elsewhere");
    });
    await give();

    expect(screen.getByText("from a colleague.csv")).toBeDefined();
    expect(
      screen.getByText("This import changed, so we stopped sending your file."),
    ).toBeDefined();
  });

  it("doesn't offer the same step again when the import can't be loaded after it", async () => {
    await open();
    once("PUT file", takeArrived, takeArrived, takeArrived, takeArrived, () => {
      once("GET", offline, offline, offline);

      return takeArrived();
    });
    await give();
    await pass(10_000);

    expect(screen.getByText(/^Your change is saved\./)).toBeDefined();
    expect(document.querySelector('input[type="file"]')).toBeNull();

    await press("Try again");
    expect(screen.getByText(FILE_STATE_WORDS.waiting.happened)).toBeDefined();
  });

  it("leaves the focus where the person is when a file arrives", async () => {
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    const last = Promise.withResolvers<Response>();
    once("PUT part", async () => {
      await last.promise;

      return storePart(new Uint8Array(PART_BYTES));
    });
    await open();
    await give();
    elsewhere.focus();
    last.resolve(uploaded());
    await pass();
    await pass();

    expect(heading("Your file")).not.toBeNull();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});

describe("#2558 a file that is there", () => {
  it.each(["file_infected", "file_not_safe"] as const)(
    "stays on the page after %s, with one next step, and opens no other step",
    async (code) => {
      const { reason: happened, nextStep } = OUTCOMES[code];
      view = withFile({
        state: code === "file_infected" ? "infected" : "refused",
        advice: { happened, nextStep },
        separator: null,
        summary: null,
      });
      await open();

      expect(screen.getByText("people.csv")).toBeDefined();
      expect(screen.getByText(happened)).toBeDefined();
      expect(screen.getByText(nextStep)).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Read the file again" }),
      ).toBeNull();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(requests("GET file")).toEqual([]);

      const [file, columns] = within(
        screen.getByRole("navigation", { name: "Steps of this import" }),
      ).getAllByRole("listitem");

      expect(file?.textContent).toContain("Needs fixing");
      expect(columns?.textContent).toContain(
        "First we need to read your file.",
      );
    },
  );

  it("shows a stopped file as a draft that waits for another file, and asks no more", async () => {
    const { reason: happened, nextStep } = OUTCOMES.rows_exceeded;
    view = withFile(WAITING);
    await open();
    const status = () => document.querySelector("[data-status]")?.textContent;
    expect(status()).toBe("Checking file");
    await pass(5000);
    expect(requests("GET")).toHaveLength(2);

    view = withFile(
      { ...WAITING, state: "stopped", advice: { happened, nextStep } },
      { status: { code: "draft", label: "Draft" } },
    );
    await pass(5000);
    expect(status()).toBe("Draft");
    expect(screen.getByText(happened)).toBeDefined();
    expect(screen.getByText(nextStep)).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeDefined();
    expect(
      within(
        screen.getByRole("navigation", { name: "Steps of this import" }),
      ).getAllByRole("listitem")[0]?.textContent,
    ).toContain("Needs fixing");

    const { length } = requests("GET");
    await pass(60_000);
    expect(requests("GET")).toHaveLength(length);
  });

  it("shows what was read as soon as it is, and says so once", async () => {
    view = withFile(WAITING);
    await open();
    expect(requests("GET file")).toEqual([]);

    view = withFile();
    await pass(15_000);

    expect(heading("Which row names your columns?")).not.toBeNull();

    const found = screen.getByRole("region", {
      name: "What we found in your file",
    });

    expect(found.textContent).toBe(
      "All rows in the file5Columns2SheetThis type of file has one sheet.LettersUnicode (UTF-8)",
    );
    expect(
      spoken.filter((text) => text === "We have read your file."),
    ).toHaveLength(1);
  });

  it("labels the count below the chosen header and keeps the total when picking again", async () => {
    const { summary } = readFile({});

    if (summary === null) {
      throw new Error("Missing summary");
    }

    view = withFile({ summary: { ...summary, rows: 4, allRows: 5 } });
    await open();
    expect(screen.getByText("Data rows")).toBeDefined();
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await pass();
    expect(screen.getByText("3 rows to add below this row.")).toBeDefined();
  });

  it("counts the rows below the row that names the columns", async () => {
    view = withFile();
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await pass();

    expect(screen.getByText("3 rows to add below this row.")).toBeDefined();
  });

  it("offers to read a file again that nobody reads, and asks once", async () => {
    view = withFile({
      ...WAITING,
      state: "stopped",
      advice: FILE_STATE_WORDS.asleep,
      readAgain: true,
    });
    await open();
    once("POST file/read", offline);
    await press("Read the file again");
    await pass(5000);

    const sent = requests("POST file/read").map(({ body }) => body);
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
  });

  it("asks for the import again after repeated replacements exhausted the server retries", async () => {
    view = withFile();
    once("GET", () => refuse("unexpected_failure"));
    await open();
    await pass(3000);
    expect(requests("GET")).toHaveLength(2);
    expect(screen.getByText("Unicode (UTF-8)")).toBeDefined();
  });

  it.each(["row", "separator"])(
    "leaves the old preview alone after a successful %s change",
    async (choice) => {
      view = withFile();
      await open();
      const row = choice === "row";
      fireEvent.click(
        screen.getByRole("radio", { name: row ? "Row 2" : "Semicolon" }),
      );
      await pass();
      const previews = requests("GET file").length;
      const reads = requests("GET").length;
      const revision = view.revision + 1;
      const refresh = Promise.withResolvers<Response>();
      once("GET", async () => await refresh.promise);
      once(row ? "POST header-row" : "POST file/read", () => {
        view = row
          ? withFile(
              {},
              {
                revision,
                prepared: {
                  file: readFile(),
                  fields: [],
                  picked: null,
                  lockedFields: [],
                  mapping: {
                    headerRow: 2,
                    separator: ",",
                    sheet: null,
                    confirmed: false,
                    columns: [],
                  },
                },
              },
            )
          : withFile(WAITING, { revision });

        return Response.json({ importId: ID, revision });
      });

      await press(row ? "Use this row" : "Read the file with this separator");
      expect(requests("GET file")).toHaveLength(previews);
      expect(requests("GET")).toHaveLength(reads + 1);
      expect(screen.queryByText(OUTCOMES.changed_elsewhere.reason)).toBeNull();
      refresh.resolve(Response.json(view));
      await pass();
      expect(screen.queryByText(OUTCOMES.changed_elsewhere.reason)).toBeNull();
      expect(
        heading(row ? "Confirm your columns" : "Your file"),
      ).not.toBeNull();
    },
  );

  it("shows a stale preview refusal only if the refresh leaves the same view", async () => {
    view = withFile();
    const refresh = Promise.withResolvers<Response>();
    once(
      "GET",
      () => Response.json(view),
      async () => await refresh.promise,
    );
    once("GET file", () => refuse("changed_elsewhere"));
    await open();

    expect(requests("GET")).toHaveLength(2);
    expect(screen.queryByText(OUTCOMES.changed_elsewhere.reason)).toBeNull();
    refresh.resolve(Response.json(view));
    await pass();
    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
    expect(requests("GET")).toHaveLength(2);
    expect(requests("GET file")).toHaveLength(1);
  });

  it("refreshes an unpolled review before showing another file's first rows", async () => {
    const a = readFile({ name: "a.csv" });
    view = importWith({ new: 4 }, { prepared: { ...PREPARED, file: a } });
    const notices: string[] = [];

    const alerts = new MutationObserver(() => {
      if (
        document.body.textContent.includes(OUTCOMES.changed_elsewhere.reason)
      ) {
        notices.push(OUTCOMES.changed_elsewhere.reason);
      }
    });

    alerts.observe(document.body, { childList: true, subtree: true });
    await open();
    once("GET file", () => {
      view = withFile(
        {
          id: UPLOAD,
          name: "b.csv",
          summary: {
            rows: 2,
            columns: 2,
            sheet: "One",
            formulas: null,
            text: "Unicode (UTF-8)",
          },
        },
        { revision: 8 },
      );

      return refuse("changed_elsewhere");
    });
    fireEvent.click(screen.getByRole("button", { name: /^File/ }));
    await pass();

    alerts.disconnect();
    expect(notices).toEqual([]);

    const previews = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => urlOf(input))
      .filter(({ pathname }) => pathname.endsWith("/file"));

    expect(
      previews.map(({ searchParams }) => Object.fromEntries(searchParams)),
    ).toMatchObject([
      { fileId: a.id, expectedRevision: "7" },
      { fileId: UPLOAD, expectedRevision: "8" },
    ]);
    expect(document.body.textContent).not.toContain("a.csv");
    expect(document.body.textContent).toContain("b.csv");
    expect(screen.getByRole("radio", { name: "Row 2" })).toBeDefined();
    expect(screen.queryByRole("radio", { name: "Row 3" })).toBeNull();
  });

  it.each(["another separator", "a check", "another file"])(
    "keeps the refusal of a separator after %s",
    async (why) => {
      view = withFile();
      await open();
      fireEvent.click(screen.getByRole("radio", { name: "Semicolon" }));
      await pass();
      once("POST file/read", () => {
        view =
          why === "a check"
            ? importWith({ new: 4 })
            : withFile(
                why === "another file"
                  ? { id: UPLOAD, separator: ";" }
                  : { separator: "\t", readRevision: 2 },
                { revision: 5 },
              );

        return refuse("changed_elsewhere");
      });
      await press("Read the file with this separator");
      expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
      expect(screen.queryByText(/Your choices are still here/)).toBeNull();
    },
  );

  it("does not promise to keep a rejected header choice", async () => {
    view = withFile();
    await open();
    once("POST header-row", () => {
      view = withFile(
        {},
        {
          revision: 5,
          prepared: {
            file: readFile(),
            fields: [],
            picked: null,
            lockedFields: [],
            mapping: {
              headerRow: 1,
              sheet: null,
              confirmed: false,
              columns: [],
              separator: ",",
            },
          },
        },
      );

      return refuse("changed_elsewhere");
    });
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await press("Use this row");
    expect(heading("Confirm your columns")).toBeDefined();
    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
    expect(screen.queryByText(/Your choices are still here/)).toBeNull();
  });

  it("refreshes a finished read when a retry from another tab is stale", async () => {
    view = withFile({
      ...WAITING,
      state: "stopped",
      advice: FILE_STATE_WORDS.asleep,
      readAgain: true,
      readRevision: 7,
    });
    await open();
    once("POST file/read", () => {
      view = withFile({ readRevision: 8 });

      return refuse("changed_elsewhere");
    });
    await press("Read the file again");
    expect(
      requests("POST file/read").map(({ body }) =>
        z.json().parse(JSON.parse(body)),
      ),
    ).toMatchObject([{ readRevision: 7 }]);
    expect(screen.getByText("Unicode (UTF-8)")).toBeDefined();
    expect(screen.queryByText(OUTCOMES.changed_elsewhere.reason)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Read the file again" }),
    ).toBeNull();
  });

  it("asks about letters before anything else, and goes on after the answer", async () => {
    view = withFile({ letters: { samples: ["José", "Müller", "José"] } });
    await open();

    expect(screen.getAllByText("José")).toHaveLength(1);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.getByRole("navigation", { name: "Steps of this import" })
        .textContent,
    ).toContain("First confirm the letters in your file.");

    once("POST file/letters", () => {
      view = withFile();

      return Response.json({ importId: ID, revision: 4 });
    });
    screen.getByRole("button", { name: "Yes, they look right" }).focus();
    await press("Yes, they look right");

    expect(screen.getByRole("radio", { name: "Row 1" })).toBeDefined();
    expect(document.activeElement).toBe(
      heading("Which row names your columns?"),
    );
  });

  it("shows no letters while values are hidden, and says how to see them", async () => {
    view = withFile({ name: null, letters: { samples: null } });
    await open(true);

    expect(screen.getByText(/^You can't check letters while/)).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Yes, they look right" }),
    ).toBeNull();
  });

  it("reads the file again with another separator before it takes a row", async () => {
    view = withFile();
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Semicolon" }));
    await pass();

    expect(screen.queryByRole("radio", { name: "Row 1" })).toBeNull();
    expect(screen.getByRole("region", { name: "First rows" })).toBeDefined();

    await press("Read the file with this separator");
    expect(
      requests("POST file/read").map(({ body }) =>
        z
          .object({
            separator: z.string(),
            expectedRevision: z.number(),
            readRevision: z.number(),
          })
          .parse(JSON.parse(body)),
      ),
    ).toEqual([
      { separator: ";", expectedRevision: view.revision, readRevision: 1 },
    ]);
  });

  it.each([
    [
      "infected",
      {
        happened: OUTCOMES.file_infected.reason,
        nextStep: OUTCOMES.file_infected.nextStep,
      },
    ],
    ["stopped", FILE_STATE_WORDS.asleep],
  ] as const)(
    "says a change to %s in its notice only",
    async (state, advice) => {
      view = withFile(WAITING);
      await open();
      view = withFile({ ...WAITING, state, advice });
      await pass(15_000);

      expect(
        screen.getByText(advice.happened).closest('[role="alert"]'),
      ).not.toBeNull();
      expect(says(advice.happened)).toEqual([]);
    },
  );

  it.each(["名簿.csv", "ก.csv", "Анна.csv"])(
    "keeps the whole short name %s",
    async (name) => {
      view = withFile({ name });
      await open();
      expect(screen.getByText(name)).toBeDefined();
    },
  );

  it("removes direction marks and line breaks from a file name", async () => {
    view = withFile({ name: "people\u202Evsc.exe\n.csv" });
    await open();
    expect(screen.getByText("peoplevsc.exe.csv")).toBeDefined();
  });

  it.each([
    "รายชื่อเดือนพฤษภาคม-รายชื่อเดือนพฤษภาคม-รายชื่อเดือนพฤษภาคม.csv",
    "people-of-the-spring-conference-in-may-2026.csv",
  ])("shortens %s until the reader asks for the whole name", async (name) => {
    view = withFile({ name });
    await open();
    expect(screen.queryByText(name)).toBeNull();
    await press("Show full file name");
    expect(screen.getByText(name)).toBeDefined();
    await pass(10_000);
    expect(screen.getByText(name)).toBeDefined();
    await press("Shorten file name");
    expect(screen.queryByText(name)).toBeNull();
  });

  it("shows no value of the former answer once values are hidden", async () => {
    view = withFile();
    await open();
    expect(screen.getByText("First name | Email")).toBeDefined();

    once("GET file", async () => await new Promise<Response>(() => {}));
    view = { ...withFile({ name: null }), hidden: true };
    await pass(10_000);

    expect(screen.queryByText("First name | Email")).toBeNull();
    expect(screen.queryByText("Export of 1 May")).toBeNull();
  });

  it.each([
    ["can't be read with it", () => refuse("file_over_limits")],
    ["are not there", () => Response.json({ separator: ";", rows: [] })],
  ])(
    "offers no other separator when the first rows %s",
    async (_name, answer) => {
      view = withFile();
      await open();
      once("GET file", answer);
      fireEvent.click(screen.getByRole("radio", { name: "Semicolon" }));
      await pass();

      expect(
        screen.queryByRole("button", {
          name: "Read the file with this separator",
        }),
      ).toBeNull();
      expect(screen.getByRole("radio", { name: "Comma" })).toBeDefined();
      expect(screen.queryByText(/^Split the file/)).toBeNull();
    },
  );

  it.each([";", null] as const)(
    "lets another separator be chosen after a read stopped (stored: %s)",
    async (stored) => {
      view = withFile({
        ...WAITING,
        state: "stopped",
        advice: FILE_STATE_WORDS.tooMuch,
        otherSeparator: true,
        separator: stored,
      });
      once("GET file", () =>
        Response.json({
          separator: ";",
          rows: [{ row: 1, cells: ["a"], count: 1 }],
        }),
      );
      await open();

      const name = "Read the file with this separator";
      expect(screen.getByText(FILE_STATE_WORDS.tooMuch.nextStep)).toBeDefined();
      expect(screen.queryByRole("button", { name })).toBeNull();
      expect(screen.queryByRole("radio", { name: "Row 1" })).toBeNull();

      fireEvent.click(screen.getByRole("radio", { name: "Comma" }));
      await pass();
      await press(name);
      expect(
        requests("POST file/read").map(({ body }) =>
          z
            .object({
              separator: z.string(),
              expectedRevision: z.number(),
              readRevision: z.number(),
            })
            .parse(JSON.parse(body)),
        ),
      ).toEqual([
        { separator: ",", expectedRevision: view.revision, readRevision: 1 },
      ]);
    },
  );

  it("lets another separator be chosen when not even the first rows can be read", async () => {
    view = withFile({
      ...WAITING,
      state: "stopped",
      advice: FILE_STATE_WORDS.tooMuch,
      otherSeparator: true,
    });
    once("GET file", () => refuse("file_over_limits"));
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Tab" }));
    await pass();

    expect(
      screen.getByRole("button", { name: "Read the file with this separator" }),
    ).toBeDefined();
  });

  it("describes the separators with their note", async () => {
    view = withFile();
    await open();

    const group = screen.getByRole("radiogroup", {
      name: "What separates the values?",
    });

    const note = document.querySelector(
      `[id="${group.getAttribute("aria-describedby")}"]`,
    );

    expect(note?.textContent).toMatch(/^We read the whole file again/);
  });

  it("keeps the focus on the page after Try again above the steps", async () => {
    view = withFile(WAITING);
    await open();
    once("GET", offline, offline, offline);
    await pass(9000);

    const again = screen.getByRole("button", { name: "Try again" });
    again.focus();
    await press("Try again");
    await pass();

    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(heading("Your file"));
  });
});

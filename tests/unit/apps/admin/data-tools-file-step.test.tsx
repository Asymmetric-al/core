// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { hasUnsavedWork } from "../../../../packages/database/unsaved-work";
import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  FileAnswer,
  ImportAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { FILE_STATE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { readFile } from "./file-fixture";
import { NO_OUTCOMES } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const UPLOAD = "1c9f2f9e-0b1c-4a0e-8f5d-6f1f1b2f3a44";
const SIZE = PART_BYTES * 3 + 5;

const DRAFT: ImportAnswer = {
  id: ID,
  hidden: false,
  name: "People import",
  kind: "People import",
  status: { code: "draft", label: "Draft" },
  revision: 3,
  confirmed: false,
  check: null,
  groups: [],
  plan: null,
  outcomes: NO_OUTCOMES,
  confirm: null,
  notice: null,
  prepared: { file: null, mapping: null, fields: [] },
};

const withFile = (
  changes: Partial<FileAnswer> = {},
  view: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  ...DRAFT,
  status: { code: "checking_file", label: "Checking file" },
  revision: 4,
  prepared: { file: readFile(changes), mapping: null, fields: [] },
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
}

type Reply = () => Response | Promise<Response>;

let view: ImportAnswer;
let received: number;
let next: Map<string, Reply[]>;
let asked: Asked[];
let spoken: string[];
let observer: MutationObserver;

const uploaded = () =>
  Response.json({
    importId: ID,
    revision: received === SIZE ? 4 : 3,
    uploadId: UPLOAD,
    receivedBytes: received,
    finished: received === SIZE,
  });

const takePart = (body: BodyInit | null | undefined) => {
  received += sentPart.parse(body).byteLength;

  if (received === SIZE) {
    view = withFile(WAITING);
  }

  return uploaded();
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

const open = async (hidden = false) => {
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={new QueryClient()}>
        <ImportSteps importId={ID} hidden={hidden} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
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

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  view = DRAFT;
  received = 0;
  next = new Map();
  asked = [];
  spoken = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const place = url.pathname.split(ID).at(-1)?.slice(1) ?? "";
    const address = `${init?.method ?? "GET"} ${place}`.trim();
    const from = url.searchParams.get("from");

    asked.push({
      address,
      from: from === null ? undefined : Number(from),
      body: z.string().catch("").parse(init?.body),
    });

    const reply = next.get(address)?.shift();

    if (reply !== undefined) {
      return await reply();
    }

    switch (address) {
      case "GET": {
        return Response.json(view);
      }

      case "POST file": {
        return uploaded();
      }

      case "PUT file": {
        return takePart(init?.body);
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
      screen.getByText("Up to 2 GB. Excel files up to 50 MB."),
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

describe("#2558 sending a file", () => {
  it("sends it in parts, one after the other, and shows the import when it is whole", async () => {
    await open();
    await give();

    expect(requests("PUT file").map(({ from }) => from)).toEqual([
      0,
      PART_BYTES,
      PART_BYTES * 2,
      PART_BYTES * 3,
    ]);
    expect(requests("POST file")).toHaveLength(1);
    expect(heading("Your file")).not.toBeNull();
    expect(screen.getByText(FILE_STATE_WORDS.waiting.happened)).toBeDefined();
  });

  it("shows how much has arrived", async () => {
    const waits = Promise.withResolvers<Response>();
    once("PUT file", async () => await waits.promise);
    await open();
    received = PART_BYTES;
    await give();

    const bar = screen.getByRole("progressbar", { name: "Sending your file" });
    expect(bar.getAttribute("aria-valuenow")).toBe("33");
    expect(
      screen.getByText(
        "1 MB of 3 MB sent. Stay on this step until your file has arrived.",
      ),
    ).toBeDefined();
    waits.resolve(uploaded());
  });

  it("goes on from the last byte that arrived, by itself, and says so once", async () => {
    await open();
    once("PUT file", () => {
      received = PART_BYTES;

      return offline();
    });
    once("POST file", uploaded, offline, offline);
    await give();
    expect(screen.getByText(/^We can't send right now\./)).toBeDefined();
    await pass(10_000);

    expect(requests("PUT file").map(({ from }) => from)).toEqual([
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
    once("PUT file", offline);
    await give();
    await pass(600_000);
    expect(requests("POST file")).toHaveLength(1);

    online.mockReturnValue(true);
    globalThis.dispatchEvent(new Event("online"));
    await pass();
    expect(heading("Your file")).not.toBeNull();
  });

  it("offers to go on after too long a break, with the same session", async () => {
    await open();
    once("PUT file", offline);
    once("POST file", uploaded, ...Array.from({ length: 6 }, () => offline));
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
    always("PUT file", broken);
    await give();
    await pass(120_000);

    expect(requests("PUT file")).toHaveLength(7);
    expect(
      screen.getAllByText(/^We couldn't send your file for a while\./),
    ).not.toEqual([]);
    expect(says("We can't send right now.")).toHaveLength(1);
    expect(says("Sending goes on.")).toEqual([]);
  });

  it("gives up when no part gets the file any further", async () => {
    await open();
    always("PUT file", uploaded);
    await give();
    await pass(120_000);

    expect(requests("PUT file")).toHaveLength(7);
    expect(
      screen.getAllByText(/^We couldn't send your file for a while\./),
    ).not.toEqual([]);
  });

  it("goes on when the store is back after two failures", async () => {
    await open();
    once("PUT file", broken, broken);
    await give();
    await pass(10_000);

    expect(says("We can't send right now.")).toHaveLength(1);
    expect(says("Sending goes on.")).toHaveLength(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it("asks for the file again when the browser can't read it any more", async () => {
    const file = new File([new Uint8Array(SIZE)], "families.csv");
    const whole = file.slice.bind(file);
    vi.spyOn(file, "slice").mockImplementation((from, to) => {
      const part = whole(from, to);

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
      screen.getAllByText("We can't read this file any more. Choose it again."),
    ).not.toEqual([]);
    expect(requests("PUT file")).toHaveLength(1);
    expect(requests("DELETE file")).toHaveLength(1);
    expect(says("We can't send right now")).toEqual([]);
    expect(
      screen.queryByRole("button", { name: "Continue sending" }),
    ).toBeNull();
  });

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
    once("PUT file", async () => await new Promise<Response>(() => {}));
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
          prepared: { file: readFile(), mapping: columns, fields: [] },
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
    once("PUT file", async () => await new Promise<Response>(() => {}));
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
    expect(requests("PUT file")).toHaveLength(1);
  });

  it("gives the first file up when another one is chosen meanwhile", async () => {
    once("PUT file", async () => await new Promise<Response>(() => {}));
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
    once(
      "PUT file",
      ...Array.from({ length: 4 }, (_value, index) => () => {
        if (index === 3) {
          once("GET", offline, offline, offline);
        }

        received = Math.min(SIZE, PART_BYTES * (index + 1));

        if (received === SIZE) {
          view = withFile(WAITING);
        }

        return uploaded();
      }),
    );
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
    once("PUT file", async () => {
      await last.promise;

      return takePart(new Uint8Array(PART_BYTES));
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
      "Rows5Columns2SheetThis type of file has one sheet.LettersUnicode (UTF-8)",
    );
    expect(
      spoken.filter((text) => text === "We have read your file."),
    ).toHaveLength(1);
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
          .object({ separator: z.string(), expectedRevision: z.number() })
          .parse(JSON.parse(body)),
      ),
    ).toEqual([{ separator: ";", expectedRevision: view.revision }]);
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
            .object({ separator: z.string(), expectedRevision: z.number() })
            .parse(JSON.parse(body)),
        ),
      ).toEqual([{ separator: ",", expectedRevision: view.revision }]);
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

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
import { PART_BYTES } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  FileAnswer,
  ImportAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { FILE_STATE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { readFile } from "./file-fixture";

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
  outcomes: { written: 0, notWritten: 0 },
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
  received += body instanceof Blob ? body.size : 0;

  if (received === SIZE) {
    view = withFile(WAITING);
  }

  return uploaded();
};

const once = (address: string, ...replies: Reply[]) => {
  next.set(address, replies);
};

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
  const file = new File([new Uint8Array(size)], name);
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
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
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
      body: init?.body instanceof Blob ? "" : String(init?.body),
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

    expect(screen.getByText("CSV, TSV or text files")).toBeDefined();
    expect(screen.getByText("Up to 2 GB")).toBeDefined();
  });

  it.each(["people.xlsx", "people.pdf"])(
    "refuses %s with the types it takes, and sends nothing",
    async (name) => {
      await open();
      await give(10, name);

      expect(
        screen.getByText(
          "We can't read this type of file. Choose a CSV, TSV or text file.",
        ),
      ).toBeDefined();
      expect(requests("POST file")).toEqual([]);
    },
  );

  it("refuses a file over the limit with both sizes, and sends nothing", async () => {
    await open();

    const file = new File(["a"], "gifts.csv");
    Object.defineProperty(file, "size", { value: 2_400_000_000 });
    fireEvent.change(
      document.querySelector('input[type="file"]') ?? document.body,
      { target: { files: [file] } },
    );
    await pass();

    expect(
      screen.getByText(/^This file is 2\.4 GB\. The limit is 2 GB\./),
    ).toBeDefined();
    expect(requests("POST file")).toEqual([]);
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
      screen.getByText("1 MB of 3 MB sent. Keep this page open."),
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
    expect(screen.getByText(/^We lost the connection\./)).toBeDefined();
    await pass(10_000);

    expect(requests("PUT file").map(({ from }) => from)).toEqual([
      0,
      PART_BYTES,
      PART_BYTES * 2,
      PART_BYTES * 3,
    ]);
    expect(new Set(operations()).size).toBe(1);
    expect(
      spoken.filter((text) => text.startsWith("We lost the connection")),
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

    expect(screen.getAllByText(/^We lost the connection for too/)).not.toEqual(
      [],
    );
    await press("Continue sending");
    await pass(1000);
    expect(new Set(operations()).size).toBe(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it("keeps the session of a person who has to sign in again", async () => {
    await open();
    once("PUT file", () => refuse("sign_in_needed"));
    await give();

    expect(screen.getByText("You're signed out. Sign in again.")).toBeDefined();
    await press("Continue sending");
    expect(new Set(operations()).size).toBe(1);
    expect(heading("Your file")).not.toBeNull();
  });

  it("begins again when the server gave the upload up", async () => {
    await open();
    once("PUT file", () => refuse("file_incomplete"));
    await give();
    await press("Continue sending");

    expect(new Set(operations()).size).toBe(2);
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

      return takePart(new Blob([new Uint8Array(PART_BYTES)]));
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
        z.object({ separator: z.string() }).parse(JSON.parse(body)),
      ),
    ).toEqual([{ separator: ";" }]);
  });
});

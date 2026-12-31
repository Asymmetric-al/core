// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type {
  ImportAnswer,
  OutcomesAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { answerSave, changedBy, TOO_LATE } from "./draft-saves-fixture";
import { readFile } from "./file-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const KNOWN = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a12";
const QUESTION = "Which system do these IDs come from?";

const FIELDS = [
  {
    key: "first_name",
    label: "First name",
    required: true,
    address: false,
    kind: "text",
    blankTokens: ["N/A"],
  },
  {
    key: "constituent_id",
    label: "Donor ID",
    required: false,
    address: false,
    kind: "source_id",
    blankTokens: ["N/A"],
  },
];

type Sources = NonNullable<ImportAnswer["prepared"]>["sources"];

const columnsOf = (sources: Sources, confirmed = false): ImportAnswer => ({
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
  outcomes: {
    written: 0,
    notWritten: 0,
    filledIn: 0,
    notFilledIn: 0,
    kept: 0,
    allKept: 0,
  },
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
    file: readFile({ name: "People.csv" }),
    fields: FIELDS,
    picked: null,
    lockedFields: [],
    sources,
    mapping: {
      headerRow: 1,
      fileId: "file-1",
      version: confirmed ? 2 : 1,
      separator: ",",
      sheet: null,
      confirmed,
      columns: FIELDS.map(({ key, label }, index) => ({
        column: index + 1,
        header: label,
        empty: false,
        proposed: key,
        examples: [],
        field: confirmed ? key : null,
      })),
    },
  },
});

const asking = (
  known: NonNullable<Sources>["known"] = [],
  chosen: string | null = null,
) => ({ fields: ["constituent_id"], known, chosen });

const SITESTACKER = [{ id: KNOWN, label: "Sitestacker" }];

const finished: ImportAnswer = {
  ...columnsOf(undefined, true),
  status: { code: "done", label: "Done" },
  confirmed: true,
  plan: { revision: 1, rows: 2, new: 2, updates: 0, needsFixing: 0 },
  outcomes: {
    written: 2,
    notWritten: 0,
    filledIn: 0,
    notFilledIn: 0,
    kept: 0,
    allKept: 0,
  },
};

const outcomes: OutcomesAnswer = {
  rows: [
    { row: 2, happened: "Added", nextStep: null, notes: [] },
    {
      row: 3,
      happened: "Added",
      nextStep: null,
      notes: [],
      duplicate: {
        happened: "This may be a person who was already in Asym.",
        nextStep: "Look at both records",
        path: "/duplicates/one",
      },
    },
  ],
  nextAfterRow: null,
  notOpen: null,
};

const unfiled: OutcomesAnswer = {
  ...outcomes,
  rows: outcomes.rows.map(({ duplicate: _, ...row }) => row),
};

let view: ImportAnswer;
let sent: unknown[];
let reads: number;
let refusal: keyof typeof OUTCOMES;
let meanwhile: ImportAnswer | undefined;
let savedAs: ImportAnswer | undefined;
let lostColumns: boolean;
let lostPlans: unknown[] | undefined;

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (shown: ImportAnswer) => {
  view = shown;
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={new QueryClient()}>
        <ImportSteps importId={ID} hidden={false} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await pass();
};

const choose = async (name: string) => {
  fireEvent.click(screen.getByRole("radio", { name }));
  await pass();
};

const check = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Check the rows" }));
  await pass();
};

const name = async (value: string) => {
  fireEvent.change(
    screen.getByRole("textbox", { name: "Name of the system" }),
    { target: { value } },
  );
  await pass();
};

const confirmedWith = (sources: Sources): ImportAnswer => {
  const { prepared } = view;

  if (!prepared?.mapping) {
    throw new Error("No columns to confirm.");
  }

  const { mapping } = prepared;

  return {
    ...view,
    revision: view.revision + 1,
    prepared: {
      ...prepared,
      sources,
      mapping: {
        ...mapping,
        confirmed: true,
        version: (mapping.version ?? 0) + 1,
      },
    },
  };
};

const useBoth = async () => {
  await choose("Use as First name");
  await choose("Use as Donor ID");
};

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  reads = 0;
  refusal = "source_name_not_usable";
  meanwhile = undefined;
  savedAs = undefined;
  lostColumns = false;
  lostPlans = undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    await Promise.resolve();

    if (init?.method === "PATCH") {
      const { response, view: next } = answerSave(
        view,
        pathname,
        z.string().parse(init.body),
      );

      view = next;

      return response;
    }

    if (pathname.endsWith("/columns")) {
      sent.push(z.json().parse(JSON.parse(z.string().parse(init?.body))));

      if (savedAs !== undefined) {
        view = savedAs;

        if (lostColumns) {
          throw new TypeError("Failed to fetch");
        }

        return Response.json({ importId: ID, revision: savedAs.revision });
      }

      const { reason, nextStep, status } = OUTCOMES[refusal];
      view = meanwhile ?? view;

      if (refusal === "changed_elsewhere") {
        return changedBy(TOO_LATE);
      }

      return Response.json(
        { error: reason, code: refusal, nextStep },
        { status },
      );
    }

    if (pathname.endsWith("/plan")) {
      if (lostPlans !== undefined) {
        lostPlans.push(
          z.json().parse(JSON.parse(z.string().parse(init?.body))),
        );
        throw new TypeError("Failed to fetch");
      }

      const { reason, nextStep, status } = OUTCOMES.changed_elsewhere;

      return Response.json(
        { error: reason, code: "changed_elsewhere", nextStep },
        { status },
      );
    }

    if (pathname.endsWith("/outcomes")) {
      return Response.json(view.filing === true ? unfiled : outcomes);
    }

    reads += 1;

    return Response.json(view);
  });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2569 the source of the IDs in a file", () => {
  it("is asked when, and only when, the ID column is used", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    expect(screen.queryByText(QUESTION)).toBeNull();

    await useBoth();
    expect(screen.getByRole("radiogroup", { name: QUESTION })).toBeDefined();

    fireEvent.click(
      screen.getAllByRole("radio", { name: "Leave out" })[1] ?? document.body,
    );
    await pass();
    expect(screen.queryByText(QUESTION)).toBeNull();
    await choose("We don't need it in Asym");

    await check();
    expect(sent).toMatchObject([{ expectedRevision: 6 }]);
    expect(sent[0]).not.toHaveProperty("source");
  });

  it("sends nothing without an answer, and ties the error to the question", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await check();

    const group = screen.getByRole("radiogroup", { name: QUESTION });
    const error = screen.getByText("Choose the system these IDs come from.");

    expect(sent).toEqual([]);
    expect(group.getAttribute("aria-invalid")).toBe("true");
    expect(group.getAttribute("aria-describedby")).toContain(error.id);
    expect(group.contains(document.activeElement)).toBe(true);
  });

  it("sends the system that was chosen", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await choose("Sitestacker");
    await check();

    expect(sent).toMatchObject([{ source: { id: KNOWN } }]);
  });

  it("asks for the name of another system, and says when it can't be used", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await choose("Another system");
    await check();

    const box = screen.getByRole("textbox", { name: "Name of the system" });
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(box);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(box.getAttribute("aria-describedby")).toContain(
      screen.getByText("Enter the name of the system.").id,
    );

    await name(" Old donor list ");
    await check();
    expect(sent).toMatchObject([{ source: { name: "Old donor list" } }]);
    expect(
      screen.getByText(OUTCOMES.source_name_not_usable.reason),
    ).toBeDefined();
  });

  it("asks only for a name while no system is known", async () => {
    await open(columnsOf(asking()));
    await useBoth();

    expect(screen.queryByRole("radio", { name: "Another system" })).toBeNull();
    await name("SiteStacker");
    await check();
    expect(sent).toMatchObject([{ source: { name: "SiteStacker" } }]);
  });

  it("keeps the earlier answer when the columns are opened again", async () => {
    await open(columnsOf(asking(SITESTACKER, KNOWN), true));

    expect(
      screen
        .getByRole("radio", { name: "Sitestacker" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await check();
    expect(sent).toMatchObject([{ source: { id: KNOWN } }]);
  });

  it("shows the known system after a name was saved for it, though the check did not start", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await choose("Another system");
    await name("Site Stacker");
    savedAs = confirmedWith(asking(SITESTACKER, KNOWN));
    await check();

    expect(sent).toMatchObject([{ source: { name: "Site Stacker" } }]);
    expect(
      screen
        .getByRole("radio", { name: "Sitestacker" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.queryByRole("textbox", { name: "Name of the system" }),
    ).toBeNull();
  });

  it("keeps one column operation when its reply with a new source ID was lost", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await choose("Another system");
    await name("Site Stacker");
    savedAs = confirmedWith(asking(SITESTACKER, KNOWN));
    lostColumns = true;
    lostPlans = [];
    await check();
    await pass(5000);
    await pass();
    expect
      .soft(document.body.textContent)
      .not.toContain("Somebody changed these choices meanwhile.");
    expect
      .soft(
        screen
          .getByRole("radio", { name: "Sitestacker" })
          .getAttribute("aria-checked"),
      )
      .toBe("true");
    lostColumns = false;
    await check();
    await pass(5000);
    expect(new Set(sent.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(sent[0]).toMatchObject({
      source: { name: "Site Stacker" },
      expectedRevision: 5,
    });
    expect(lostPlans[0]).toMatchObject({ expectedRevision: 6 });
  });

  it("does not take a different source as its own when the save reply is lost", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await choose("Another system");
    await name("Old donor list");
    savedAs = confirmedWith(asking(SITESTACKER, KNOWN));
    lostColumns = true;
    await check();
    await pass(5000);
    await pass();
    expect(
      screen.getByText("Somebody changed these choices meanwhile."),
    ).toBeDefined();
  });

  it("retries one check after a saved source name comes back as an ID", async () => {
    await open(columnsOf(asking(SITESTACKER)));
    await useBoth();
    await choose("Another system");
    await name("Site Stacker");
    savedAs = confirmedWith(asking(SITESTACKER, KNOWN));
    lostPlans = [];
    await check();
    await pass(5000);
    await pass();
    expect(document.body.textContent).toContain("We didn't get an answer");

    const attempts = lostPlans.length;

    await check();
    await pass(5000);
    expect(lostPlans.length).toBeGreaterThan(attempts);
    expect(sent).toMatchObject([{ source: { name: "Site Stacker" } }]);
    expect(new Set(lostPlans.map((body) => JSON.stringify(body))).size).toBe(1);
  });

  it("keeps an unsaved answer when a colleague saved another system, and shows theirs when asked", async () => {
    const theirs = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a13";

    const known = [...SITESTACKER, { id: theirs, label: "Old donor list" }];

    await open(columnsOf(asking(known, KNOWN), true));
    await choose("Another system");
    await name("Card index");
    refusal = "changed_elsewhere";
    meanwhile = { ...columnsOf(asking(known, theirs), true), revision: 4 };
    await check();

    expect(screen.getByText(TOO_LATE)).toBeDefined();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Name of the system",
      }).value,
    ).toBe("Card index");

    fireEvent.click(
      screen.getByRole("button", { name: "Show the saved choices" }),
    );
    await pass();
    expect(
      screen
        .getByRole("radio", { name: "Old donor list" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("#2569 the possible duplicates in the results", () => {
  it("links a row to what was filed, and only that row", async () => {
    await open(finished);
    fireEvent.click(screen.getByRole("button", { name: "Show each row" }));
    await pass();

    const links = screen.getAllByRole("link", { name: "Look at both records" });
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toMatch(/\/duplicates\/one$/);
    expect(links[0]?.closest("li")?.textContent).toContain("Row 3");
  });

  it("adds the link to an open list once the duplicates are filed", async () => {
    await open({ ...finished, filing: true });
    fireEvent.click(screen.getByRole("button", { name: "Show each row" }));
    await pass();
    expect(screen.getByText("Row 3")).toBeDefined();
    expect(
      screen.queryByRole("link", { name: "Look at both records" }),
    ).toBeNull();

    view = finished;
    fireEvent.click(screen.getByRole("button", { name: "Look again" }));
    await pass();
    expect(
      screen.getByRole("link", { name: "Look at both records" }),
    ).toBeDefined();
  });

  it("reads a finished import again when asked, until the duplicates are listed", async () => {
    await open({ ...finished, filing: true, notice: "Not finished yet." });
    const before = reads;
    await pass(12_000);
    expect(reads).toBe(before);

    const lookAgain = screen.getByRole("button", { name: "Look again" });
    fireEvent.click(lookAgain);
    await pass();
    expect(reads).toBe(before + 1);
    expect(screen.getByText("Not finished yet.")).toBeDefined();

    view = finished;
    fireEvent.click(lookAgain);
    await pass();
    expect(screen.queryByText("Not finished yet.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Look again" })).toBeNull();
    const after = reads;
    await pass(30_000);
    expect(reads).toBe(after);
  });
});

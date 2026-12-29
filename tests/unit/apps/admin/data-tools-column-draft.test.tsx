// @vitest-environment jsdom

import { readFileSync } from "node:fs";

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
import type {
  FileStartAnswer,
  ImportAnswer,
  ImportColumnAnswer,
  RefusalAnswer,
  SavedAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { readFile } from "./file-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const REASON = "Order numbers of the bookshop";
const CELL = "03/04/2019";
const MEANWHILE = "Somebody changed these choices meanwhile.";

const DOUBT = {
  happened: "Row 3 holds a value that looks like a card number.",
  nextStep: "Leave this column out unless you know it's something else.",
};

type Rules = NonNullable<ImportColumnAnswer["rules"]>;

type Mapping = NonNullable<NonNullable<ImportAnswer["prepared"]>["mapping"]>;

const columns = (
  hidden: boolean,
  saved?: { readonly notes: boolean; readonly rules?: Rules },
): ImportColumnAnswer[] => [
  {
    column: 1,
    header: "Notes",
    empty: false,
    proposed: "notes",
    examples: [],
    field: saved?.notes === true ? "notes" : null,
    doubt: DOUBT,
    rules: saved?.rules,
  },
  {
    column: 2,
    header: "Birthday",
    empty: false,
    proposed: "born",
    examples: [],
    field: null,
    dates: {
      proposed: null,
      readable: 1,
      differs: true,
      choices: [
        {
          format: "day_first",
          label: "Day first",
          cell: hidden ? null : CELL,
          reads: hidden ? null : "3 April 2019",
          unread: 0,
        },
      ],
    },
  },
];

const importAt = (
  revision: number,
  mapping: Partial<Mapping> = {},
  more: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  id: ID,
  hidden: false,
  startedBy: "Grace Field",
  followOnly: false,
  name: "People import",
  kind: "People import",
  status: { code: "draft", label: "Draft" },
  revision,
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
    file: readFile(),
    fields: [
      {
        key: "notes",
        label: "Notes",
        required: false,
        address: false,
        kind: "text",
        blankTokens: ["N/A"],
      },
      {
        key: "born",
        label: "Birthday",
        required: false,
        address: false,
        kind: "date",
        blankTokens: ["N/A"],
      },
    ],
    lockedFields: [],
    mapping: {
      headerRow: 1,
      separator: ",",
      sheet: null,
      confirmed: false,
      fileId: "file-1",
      columns: columns(more.hidden === true),
      ...mapping,
    },
  },
  ...more,
});

const PLAN = { revision: 1, rows: 1, new: 1, updates: 0, needsFixing: 0 };

const answer = (
  body: FileStartAnswer | ImportAnswer | RefusalAnswer | SavedAnswer,
  status = 200,
) => Response.json(body, { status });

const refuse = (code: keyof typeof OUTCOMES) => {
  const { reason, nextStep, status } = OUTCOMES[code];

  return answer({ error: reason, code, nextStep }, status);
};

type Reply = () => Promise<Response> | Response;

let replies: Map<string, Reply>;
let sent: { readonly address: string; readonly body: unknown }[];

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const shows = (view: ImportAnswer) => {
  replies.set("GET", () => answer(view));
};

const client = new QueryClient();

const page = (hidden: boolean) => (
  <NuqsTestingAdapter>
    <QueryClientProvider client={client}>
      <ImportSteps importId={ID} hidden={hidden} />
    </QueryClientProvider>
  </NuqsTestingAdapter>
);

const open = async (view: ImportAnswer) => {
  shows(view);

  const { rerender } = render(page(view.hidden));
  await pass();

  return {
    hide: async (hidden: boolean) => {
      rerender(page(hidden));
      await pass();
    },
  };
};

const click = async (kind: "button" | "radio", name: RegExp | string) => {
  fireEvent.click(screen.getByRole(kind, { name }));
  await pass();
};

const reasonField = () =>
  screen.queryByRole<HTMLTextAreaElement>("textbox", {
    name: "Why it's something else",
  });

const edit = async () => {
  await click("radio", "This is something else");
  fireEvent.change(reasonField() ?? document.body, {
    target: { value: REASON },
  });
  await click("radio", "Use as Birthday");
  await click("radio", "Day first");
};

const expectDraft = () => {
  expect(
    screen
      .getByRole("radio", { name: "Day first" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(reasonField()?.value).toBe(REASON);
};

const DRAFT = [
  { column: 1, field: "notes", rules: { override: { reason: REASON } } },
  { column: 2, field: "born", rules: { dateFormat: "day_first" } },
];

const sentTo = (address: string) =>
  sent.flatMap((each) => (each.address === address ? [each.body] : []));

beforeEach(() => {
  vi.useFakeTimers();
  client.clear();
  replies = new Map();
  sent = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const step = url.pathname.split(ID).at(-1)?.slice(1) ?? "";
    const address = `${init?.method ?? "GET"} ${step}`.trim();

    if (init?.method === "POST") {
      const body: unknown = JSON.parse(z.string().parse(init.body));
      sent.push({ address, body });
    }

    const reply = replies.get(address);

    return reply === undefined ? refuse("request_refused") : await reply();
  });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2560 a lost answer while saving columns", () => {
  const saved = (version: number) => ({
    confirmed: true,
    version,
    columns: columns(false, {
      notes: true,
      rules: {
        override: { reason: REASON, yours: true, at: "2027-05-01T12:00:00Z" },
      },
    }).map((each) =>
      each.column === 2
        ? {
            ...each,
            field: "born",
            rules: { dateFormat: "day_first" as const },
          }
        : each,
    ),
  });

  const lost = (): never => {
    throw new TypeError("Failed to fetch");
  };

  const press = async () => {
    await click("button", "Check the rows");
    await pass(5000);
    await pass();
  };

  const requests = (name: string) =>
    sentTo(`POST ${name}`).map((body) =>
      z
        .object({ operationId: z.guid(), expectedRevision: z.number() })
        .parse(body),
    );

  const oneRequest = (name: string, revision: number) => {
    const calls = requests(name);
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map(({ operationId }) => operationId)).size).toBe(1);
    expect(
      new Set(calls.map(({ expectedRevision }) => expectedRevision)),
    ).toEqual(new Set([revision]));
  };

  const begin = async () => {
    await open(importAt(3, { version: 1 }));
    await edit();
    replies.set("POST columns", () => answer({ importId: ID, revision: 4 }));
  };

  it.each([
    [
      "running",
      {
        check: {
          state: "running",
          startedAt: "2027-05-01T12:00:00Z",
          working: true,
        },
      },
    ],
    ["done", { plan: PLAN }],
    [
      "stopped",
      {
        check: {
          state: "stopped",
          happened: "The file changed.",
          nextStep: "Check the rows again.",
        },
      },
    ],
  ] as const)(
    "moves to Review when this mapping's check is %s",
    async (_, checked) => {
      await begin();
      replies.set("POST plan", () => {
        shows(importAt(5, saved(2), checked));

        return lost();
      });
      await press();
      expect(
        screen.queryByRole("heading", { name: "Confirm your columns" }),
      ).toBeNull();
      expect(document.body.textContent).not.toContain(
        "We didn't get an answer",
      );
      oneRequest("columns", 3);
      oneRequest("plan", 4);
    },
  );

  it("goes straight to Review after a lost save if another tab checked these choices", async () => {
    await begin();
    replies.set("POST columns", () => {
      shows(importAt(5, saved(2), { plan: PLAN }));

      return lost();
    });
    await press();
    expect(
      screen.getByRole("heading", { name: "Review and import" }),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain(MEANWHILE);
    oneRequest("columns", 3);
    expect(requests("plan")).toEqual([]);
  });

  it("recognizes a check from another tab between losing the save reply and retrying", async () => {
    await begin();
    replies.set("POST columns", () => {
      shows(importAt(4, saved(2)));

      return lost();
    });
    await press();
    expect(document.body.textContent).not.toContain(MEANWHILE);

    replies.set("POST columns", () => answer({ importId: ID, revision: 5 }));
    replies.set("POST plan", () => {
      shows(importAt(5, saved(2), { plan: PLAN }));

      return refuse("changed_elsewhere");
    });
    await press();
    expect(
      screen.getByRole("heading", { name: "Review and import" }),
    ).toBeDefined();
    oneRequest("columns", 3);
    oneRequest("plan", 4);
  });

  it.each(["columns", "plan"])(
    "keeps a different saved rule visible after losing the %s answer at the expected version",
    async (step) => {
      await begin();
      replies.set(`POST ${step}`, () => {
        const other = saved(2);
        shows(
          importAt(
            5,
            {
              ...other,
              columns: other.columns.map((each) =>
                each.column === 2
                  ? { ...each, rules: { dateFormat: "month_first" } }
                  : each,
              ),
            },
            { plan: PLAN },
          ),
        );

        return lost();
      });
      await press();
      expectDraft();
      expect(screen.getByText(MEANWHILE)).toBeDefined();
      expect(document.body.textContent).toContain("We didn't get an answer");
    },
  );

  it("keeps a lost column answer when a colleague confirms another mapping", async () => {
    await begin();
    replies.set("POST columns", () => {
      shows(
        importAt(8, saved(3), {
          plan: PLAN,
          confirmed: true,
          status: { code: "importing", label: "Importing" },
        }),
      );

      return lost();
    });
    await press();
    expect(document.body.textContent).toContain("We didn't get an answer");
    oneRequest("columns", 3);
  });

  it.each(["columns", "plan"])(
    "repeats the original requests after a refresh and a lost %s answer",
    async (step) => {
      await begin();
      replies.set(`POST ${step}`, () => {
        shows(importAt(4, saved(2)));

        return lost();
      });
      await press();
      expect(document.body.textContent).toContain("We didn't get an answer");

      expect(document.body.textContent).not.toContain(MEANWHILE);
      replies.set("POST columns", () => answer({ importId: ID, revision: 4 }));
      replies.set("POST plan", () => {
        shows(importAt(5, saved(2), { plan: PLAN }));

        return answer({ importId: ID, revision: 5 });
      });
      await press();
      oneRequest("columns", 3);
      oneRequest("plan", 4);
      expect(
        screen.queryByRole("heading", { name: "Confirm your columns" }),
      ).toBeNull();
    },
  );

  it.each(["changed choices", "a refusal"])(
    "starts new requests after %s",
    async (change) => {
      await begin();
      replies.set("POST plan", () => {
        shows(importAt(4, saved(2)));

        return change === "a refusal" ? refuse("file_over_limits") : lost();
      });
      await press();

      if (change === "changed choices") {
        fireEvent.change(reasonField() ?? document.body, {
          target: { value: "Another reason" },
        });
      }

      replies.set("POST columns", () => answer({ importId: ID, revision: 5 }));
      replies.set("POST plan", () => refuse("file_over_limits"));
      await press();

      for (const step of ["columns", "plan"]) {
        expect(
          new Set(requests(step).map(({ operationId }) => operationId)).size,
        ).toBe(2);
      }

      expect(requests("columns").at(-1)?.expectedRevision).toBe(4);
      expect(requests("plan").at(-1)?.expectedRevision).toBe(5);
    },
  );

  it("does not check a colleague's newer mapping on a repeat", async () => {
    await begin();
    replies.set("POST plan", () => {
      shows(importAt(7, { confirmed: true, version: 3 }, { plan: PLAN }));

      return lost();
    });
    await press();
    expectDraft();
    expect(screen.getByText(MEANWHILE)).toBeDefined();
    replies.set("POST columns", () => answer({ importId: ID, revision: 7 }));
    replies.set("POST plan", () => refuse("changed_elsewhere"));
    await press();
    expectDraft();
    oneRequest("columns", 3);
    oneRequest("plan", 4);
    expect(screen.getByText(MEANWHILE)).toBeDefined();
    expect(screen.getByText("Your choices aren't saved yet.")).toBeDefined();
    expect(document.body.textContent).not.toContain("We didn't get an answer");
  });
});

describe("#2559 unsaved choices on the Columns step", () => {
  it("stay, with the person, when a check ends in the background", async () => {
    await open(
      importAt(
        5,
        { confirmed: true },
        {
          status: { code: "checking_file", label: "Checking file" },
          check: {
            state: "running",
            startedAt: "2027-05-01T12:00:00Z",
            working: true,
          },
        },
      ),
    );
    await click("button", /^Columns/);
    await edit();
    shows(importAt(6, { confirmed: true }, { plan: PLAN }));
    await pass(6000);

    expect(screen.getByRole("button", { name: /^Review/ })).toBeDefined();
    expectDraft();
    expect(screen.queryByText(MEANWHILE)).toBeNull();
  });

  const colleagueSaves = async () => {
    await open(importAt(3));
    await edit();
    replies.set("POST columns", () => {
      shows(
        importAt(
          7,
          { confirmed: true, columns: columns(false, { notes: false }) },
          { plan: PLAN },
        ),
      );

      return refuse("changed_elsewhere");
    });
    await click("button", "Check the rows");
  };

  it("stay when a colleague saved others, and go out against the new state", async () => {
    await colleagueSaves();

    expect(screen.getByText(MEANWHILE)).toBeDefined();
    expect(screen.getByText("Your choices aren't saved yet.")).toBeDefined();
    expect(document.body.textContent).not.toContain("Refresh the page");
    expectDraft();
    replies.set("POST columns", () => answer({ importId: ID, revision: 8 }));
    replies.set("POST plan", () => {
      shows(importAt(9, { confirmed: true }, { plan: PLAN }));

      return answer({ importId: ID, revision: 9 });
    });
    await click("button", "Check the rows");

    expect(sentTo("POST columns").at(-1)).toMatchObject({
      expectedRevision: 7,
      columns: DRAFT,
    });
  });

  it("give way to the saved ones when the person asks for them", async () => {
    await colleagueSaves();
    await click("button", "Show the saved choices");

    expect(screen.queryByText(MEANWHILE)).toBeNull();
    expect(
      screen
        .getAllByRole("radio", { name: "Leave out" })
        .map((radio) => radio.getAttribute("aria-checked")),
    ).toEqual(["true", "true"]);
    expect(document.activeElement).not.toBe(document.body);
  });

  const proposalBecomes = async (proposed: string | null) => {
    await open(importAt(3));
    await edit();
    replies.set("POST columns", () => {
      shows(
        importAt(4, {
          columns: columns(false).map((each) =>
            each.column === 2 ? { ...each, proposed } : each,
          ),
        }),
      );

      return refuse("changed_elsewhere");
    });
    await click("button", "Check the rows");
  };

  it.each([
    ["another field", "notes"],
    ["no field", null],
  ])(
    "ask again about a column that now suggests %s, and keep the rest",
    async (_, proposed) => {
      await proposalBecomes(proposed);

      const birthday = within(screen.getByRole("group", { name: "Birthday" }));

      expect(
        birthday
          .getAllByRole("radio")
          .map((radio) => radio.getAttribute("aria-checked")),
      ).not.toContain("true");
      expect(reasonField()?.value).toBe(REASON);

      await click("button", "Check the rows");

      expect(sentTo("POST columns")).toHaveLength(1);
    },
  );

  it.each([1, 2])(
    "promises no unedited choices after a refusal on row %i",
    async (headerRow) => {
      const leftOut = columns(false).map((each) => ({
        ...each,
        reason: "not_needed" as const,
      }));

      await open(importAt(3, { confirmed: true, columns: leftOut }));
      replies.set("POST columns", () => {
        shows(importAt(4, { headerRow, confirmed: true, columns: leftOut }));

        return refuse("changed_elsewhere");
      });
      await click("button", "Check the rows");

      expect(sentTo("POST columns")).toHaveLength(1);
      expect(screen.queryByText(/Your choices are still here/)).toBeNull();
      expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
    },
  );

  it("say that nothing was saved when something else changed meanwhile", async () => {
    await open(importAt(3));
    await edit();
    replies.set("POST columns", () => {
      shows(importAt(4));

      return refuse("changed_elsewhere");
    });
    await click("button", "Check the rows");

    expectDraft();
    expect(
      screen.getByText(
        "This import changed before we could save your choices.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "Your choices are still here. Check the rows once more.",
      ),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain("Refresh the page");
  });

  it("do not count as somebody else's when only the check failed", async () => {
    await open(importAt(3));
    await edit();
    replies.set("POST columns", () => {
      shows(
        importAt(4, {
          confirmed: true,
          columns: columns(false, {
            notes: true,
            rules: {
              override: {
                reason: REASON,
                yours: true,
                at: "2027-05-01T12:00:00Z",
              },
            },
          }),
        }),
      );

      return answer({ importId: ID, revision: 4 });
    });
    replies.set("POST plan", () => refuse("file_over_limits"));
    await click("button", "Check the rows");

    expectDraft();
    expect(screen.queryByText(MEANWHILE)).toBeNull();
  });

  it("move on after the person's own save", async () => {
    await open(importAt(3));
    await edit();
    replies.set("POST columns", () => answer({ importId: ID, revision: 4 }));
    replies.set("POST plan", () => {
      shows(importAt(5, { confirmed: true }, { plan: PLAN }));

      return answer({ importId: ID, revision: 5 });
    });
    await click("button", "Check the rows");

    expect(sentTo("POST columns")).toMatchObject([{ columns: DRAFT }]);
    expect(
      screen.queryByRole("heading", { name: "Confirm your columns" }),
    ).toBeNull();

    await click("button", /^Columns/);
    expect(
      screen
        .getAllByRole("radio", { name: "Leave out" })
        .map((radio) => radio.getAttribute("aria-checked")),
    ).toEqual(["true", "true"]);
  });

  it.each([
    ["file", { fileId: "file-2" }],
    ["row of names", { headerRow: 2 }],
    ["separator", { separator: ";" as const }],
  ])("start again when the %s changed, and say so", async (_, other) => {
    await open(importAt(3));
    await edit();
    replies.set("POST columns", () => {
      shows(importAt(4, other));

      return refuse("changed_elsewhere");
    });
    await click("button", "Check the rows");

    const text = "The file or its row of names changed. Choose again.";

    expect(screen.getByText(text)).toBeDefined();
    expect(reasonField()).toBeNull();
    await click("radio", "Use as Birthday");
    expect(screen.queryByText(text)).toBeNull();
  });
});

describe("#2559 Hide values while somebody chooses", () => {
  it("finds the same steps on the page after the switch", () => {
    const route = readFileSync(
      "apps/admin/app/(app)/granted/data-tools/imports/[importId]/page.tsx",
      "utf-8",
    );

    expect(route.match(/<ImportPage\b/g)).toHaveLength(1);
    expect(route).toMatch(
      /<ImportPage\s+importId=\{found\.id\}\s+hidden=\{hidden\}\s/,
    );
    expect(route).not.toContain("key=");

    const steps = readFileSync(
      "apps/admin/features/data-tools/import-page/import-page.tsx",
      "utf-8",
    );

    expect(steps.match(/<ImportSteps\b/g)).toHaveLength(1);
    expect(steps).toMatch(
      /<ImportSteps\s+importId=\{importId\}\s+hidden=\{hidden\}\s+streamed=\{streamed\}/,
    );
    expect(steps).not.toContain("key=");
  });

  it("shows no value for even one request, and gives the choices back", async () => {
    const { hide } = await open(importAt(3));
    await edit();

    let arrive: ((response: Response) => void) | undefined;

    replies.set(
      "GET",
      async () =>
        await new Promise<Response>((resolve) => {
          arrive = resolve;
        }),
    );
    await hide(true);

    expect(document.body.textContent).not.toContain(CELL);
    expect(document.querySelector("textarea")).toBeNull();
    arrive?.(answer(importAt(3, {}, { hidden: true })));
    await pass();

    expect(screen.getByText("Reason hidden")).toBeDefined();
    expect(document.body.innerHTML).not.toContain(REASON);
    expect(
      screen
        .getByRole("radio", { name: "Day first" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    shows(importAt(3));
    await hide(false);
    expectDraft();
  });

  it("hides typed blank words until values are shown again", async () => {
    const { hide } = await open(importAt(3));
    await click("radio", "Use as Birthday");
    await click("button", "Treat as blank");

    const typed = () =>
      screen.getByRole<HTMLInputElement>("textbox", { name: "Other text" });

    fireEvent.change(typed(), { target: { value: "Secret blank" } });
    await click("button", "Add");
    fireEvent.change(typed(), { target: { value: "Secret draft" } });
    await pass();
    shows(importAt(3, {}, { hidden: true }));
    await hide(true);

    expect(document.body.innerHTML).not.toMatch(/Secret blank|Secret draft/u);
    expect(screen.queryByRole("textbox", { name: "Other text" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "N/A" })).toBeDefined();
    shows(importAt(3));
    await hide(false);
    expect(typed().value).toBe("Secret draft");
    expect(
      screen.getByRole("checkbox", { name: "Secret blank" }),
    ).toBeDefined();
  });

  it("keeps the chosen row of names", async () => {
    replies.set("GET file", () =>
      answer({
        separator: ",",
        rows: [1, 2].map((row) => ({ row, cells: ["a", "b"], count: 2 })),
      }),
    );

    const { hide } = await open(importAt(3));
    await click("button", /^File/);
    await click("radio", "Row 2");
    shows(importAt(3, {}, { hidden: true }));
    await hide(true);

    expect(
      screen.getByRole("radio", { name: "Row 2" }).getAttribute("aria-checked"),
    ).toBe("true");
  });
});

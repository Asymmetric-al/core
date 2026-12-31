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

import { MappingRows } from "../../../../apps/admin/features/data-tools/remembered/mapping-rows";
import { Mappings } from "../../../../apps/admin/features/data-tools/remembered/mappings";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { MappingsAnswer } from "../../../../packages/api/src/admin/imports-migration/mapping-answers";
import { changeRequest } from "../../../../packages/api/src/admin/imports-migration/mapping-answers";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { refuse } from "./review-page-fixture";

type Actions = Parameters<typeof MappingRows>[0];

const row = {
  name: "Autumn contacts",
  source: "North list",
  when: "29 Dec 2026, 10:38 Indochina Time",
  by: "Robin Hill",
  edit: null,
};

const answer: MappingsAnswer = {
  any: true,
  page: 2,
  pageSize: 10,
  total: 21,
  mappings: [row],
};

function viewport(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query.includes("max-width"),
    media: query,
    addEventListener: () => null,
    removeEventListener: () => null,
    addListener: () => null,
    removeListener: () => null,
    dispatchEvent: () => false,
    onchange: null,
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("#2565 remembered mappings", () => {
  it("shows the server's second page and asks for the third without slicing the rows again", async () => {
    viewport(false);
    const turn = vi.fn<Actions["turn"]>();
    render(
      <MappingRows
        answer={answer}
        turn={turn}
        open={vi.fn<Actions["open"]>()}
      />,
    );

    const table = await screen.findByRole("table", {
      name: "Remembered mappings",
    });

    for (const text of [row.source, row.name, row.when, row.by]) {
      expect(within(table).getByText(text)).toBeTruthy();
    }

    expect(
      within(table).queryByRole("button", { name: /Rename|Delete/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    expect(turn).toHaveBeenCalledWith(3, 10);
  });

  it("opens the named mapping from its card with the displayed version and sequence", async () => {
    viewport(true);
    const open = vi.fn<Actions["open"]>();

    const edit = {
      mappingId: "00000000-0000-4000-8000-000000000022",
      sequence: 3,
      version: 7,
    };

    render(
      <MappingRows
        answer={{ ...answer, mappings: [{ ...row, edit }] }}
        turn={vi.fn<Actions["turn"]>()}
        open={open}
      />,
    );
    const card = await screen.findByRole("article", { name: row.name });

    const trigger = within(card).getByRole("button", {
      name: "Rename Autumn contacts",
    });

    fireEvent.click(trigger);
    expect(open).toHaveBeenCalledWith({
      activity: "renamed",
      name: row.name,
      target: edit,
      trigger,
    });
  });
});

describe("#2565 an open form for a remembered mapping", () => {
  const target = {
    mappingId: "00000000-0000-4000-8000-000000000022",
    sequence: 3,
    version: 7,
  };

  const LISTED: MappingsAnswer = {
    ...answer,
    page: 1,
    total: 1,
    mappings: [{ ...row, edit: target }],
  };

  const NOTHING: MappingsAnswer = {
    ...answer,
    any: false,
    page: 1,
    total: 0,
    mappings: [],
  };

  const OTHERS: MappingsAnswer = {
    ...LISTED,
    total: 21,
    mappings: [
      {
        ...row,
        name: "Another list",
        edit: { ...target, mappingId: "00000000-0000-4000-8000-000000000023" },
      },
    ],
  };

  const GONE = "We can't find “Autumn contacts” any more.";
  const RENAME = "Rename Autumn contacts";
  const DELETE = "Delete Autumn contacts";
  const NOT_NOW = OUTCOMES.temporarily_unavailable.reason;

  let listed: () => Promise<Response> | Response;
  let saved: () => Response;
  let changes: z.output<typeof changeRequest>[];

  const pass = async (ms = 50) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  const comeBack = async () => {
    window.dispatchEvent(new Event("visibilitychange"));
    await pass();
  };

  const press = async (name: string) => {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
    await pass();
  };

  const field = (name = "Mapping name") =>
    screen.getByRole<HTMLInputElement>("textbox", { name });

  const type = (text: string, name?: string) => {
    fireEvent.change(field(name), { target: { value: text } });
  };

  const alertText = () =>
    screen
      .queryAllByRole("alert")
      .map(({ textContent }) => textContent)
      .join(" ");

  const isOpen = () => screen.queryByRole("textbox", { name: "Mapping name" });

  const summary = () =>
    [...document.querySelectorAll("p[tabindex]")].find(
      (each) => each === document.activeElement,
    );

  beforeEach(async () => {
    vi.useFakeTimers();
    viewport(false);
    listed = () => Response.json(LISTED);
    saved = () => Response.json({ saved: true });
    changes = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      await Promise.resolve();

      if (init?.method === "POST") {
        changes.push(
          changeRequest.parse(JSON.parse(z.string().parse(init.body))),
        );

        return saved();
      }

      return await listed();
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <Mappings hidden={false} />
      </QueryClientProvider>,
    );
    await pass();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps its text and the focus when the list can't be read, and says so beside the list", async () => {
    await press(DELETE);
    type("Autumn", "Enter the mapping name");
    const { promise, resolve } = Promise.withResolvers<Response>();
    listed = async () => await promise;
    await comeBack();
    expect(field("Enter the mapping name").value).toBe("Autumn");

    resolve(refuse("temporarily_unavailable"));
    await pass();
    expect(alertText()).toContain(NOT_NOW);
    expect(field("Enter the mapping name").value).toBe("Autumn");
    expect(document.activeElement).toBe(field("Enter the mapping name"));
    expect(document.querySelector("table")?.textContent).toContain(row.name);

    listed = () => Response.json(LISTED);
    await press("Try again");
    expect(alertText()).toBe("");
    expect(field("Enter the mapping name").value).toBe("Autumn");
    expect(summary()).toBeDefined();
  });

  it("stays when the list shows other mappings here", async () => {
    await press(RENAME);
    type("Spring contacts");
    listed = () => Response.json(OTHERS);
    await comeBack();

    expect(field().value).toBe("Spring contacts");
    expect(document.activeElement).toBe(field());
    expect(alertText()).toBe("");

    await press("Cancel");
    expect(isOpen()).toBeNull();
    expect(summary()).toBeDefined();
  });

  it("stays when a search doesn't find the mapping any more", async () => {
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Autumn" },
    });
    await press("Search");
    await press(RENAME);
    type("Spring contacts");
    listed = () => Response.json({ ...NOTHING, any: true });
    await comeBack();

    expect(field().value).toBe("Spring contacts");
    expect(alertText()).toBe("");
  });

  it("closes, says that the mapping is gone and moves the focus when the person comes back", async () => {
    await press(RENAME);
    type("Spring contacts");
    listed = () => Response.json(NOTHING);
    await comeBack();

    expect(isOpen()).toBeNull();
    expect(alertText()).toContain(GONE);
    expect(summary()).toBeDefined();
  });

  it("says the same when saving finds that the mapping is gone", async () => {
    await press(RENAME);
    type("Spring contacts");
    listed = () => Response.json(NOTHING);
    saved = () => refuse("mapping_not_found");
    await press("Save name");

    expect(isOpen()).toBeNull();
    expect(alertText()).toContain(GONE);
    expect(screen.queryByText("No remembered mappings yet.")).not.toBeNull();
    expect(summary()).toBeDefined();
  });

  it.each(["Rename Another list", "Search", "Go to next page"])(
    "says so beside a list of other mappings until the person presses %s",
    async (next) => {
      await press(RENAME);
      listed = () => Response.json(OTHERS);
      saved = () => refuse("mapping_not_found");
      await press("Save name");
      expect(isOpen()).toBeNull();
      expect(alertText()).toContain(GONE);

      await press(next);
      expect(alertText()).toBe("");
    },
  );

  it("shows no name any more when saving finds that the session has ended", async () => {
    await press(RENAME);
    listed = () => refuse("sign_in_needed");
    saved = () => refuse("sign_in_needed");
    await press("Save name");

    expect(alertText()).toContain(OUTCOMES.sign_in_needed.reason);
    expect(document.body.textContent).not.toContain(row.name);
  });

  it("shows no name any more after the session has ended", async () => {
    await press(RENAME);
    type("Spring contacts");
    listed = () => refuse("sign_in_needed");
    await comeBack();
    expect(alertText()).toContain(OUTCOMES.sign_in_needed.reason);
    expect(document.body.textContent).not.toContain(row.name);

    listed = () => Response.json(LISTED);
    await press("Try again");
    expect(isOpen()).toBeNull();
    expect(screen.queryByRole("button", { name: RENAME })).not.toBeNull();
  });

  it("asks before it saves over a colleague's change, and then can be saved", async () => {
    await press(RENAME);
    type("Spring contacts");
    listed = () =>
      Response.json({
        ...LISTED,
        mappings: [
          { ...row, name: "Fall contacts", edit: { ...target, version: 8 } },
        ],
      });
    saved = () => refuse("changed_elsewhere");
    await comeBack();
    expect(alertText()).toBe("");
    expect(
      screen.queryByRole("heading", { name: "Rename “Autumn contacts”" }),
    ).not.toBeNull();

    await press("Save name");
    expect(alertText()).toContain(OUTCOMES.changed_elsewhere.reason);
    expect(alertText()).toContain("This page now shows the latest version.");
    expect(field().value).toBe("Spring contacts");
    expect(document.activeElement).toBe(field());
    expect(
      screen.queryByRole("heading", { name: "Rename “Fall contacts”" }),
    ).not.toBeNull();

    saved = () => Response.json({ saved: true });
    await press("Save name");
    expect(changes.map(({ name, version }) => [name, version])).toEqual([
      ["Spring contacts", 7],
      ["Spring contacts", 8],
    ]);
    expect(isOpen()).toBeNull();
    expect(alertText()).toBe("");
  });

  it("returns focus to the Delete button when Cancel is pressed on a wide screen", async () => {
    await press(DELETE);
    await press("Cancel");
    expect(isOpen()).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: DELETE }),
    );
  });
});

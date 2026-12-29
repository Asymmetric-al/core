// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MappingRows } from "../../../../apps/admin/features/data-tools/remembered/mapping-rows";
import type { MappingsAnswer } from "../../../../packages/api/src/admin/imports-migration/mapping-answers";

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

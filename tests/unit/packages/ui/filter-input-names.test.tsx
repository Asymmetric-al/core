// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import {
  FilterTextInput,
  FilterNumberInput,
  FilterCurrencyInput,
} from "../../../../packages/ui/components/shadcn/data-table/filters/filter-value-inputs";

afterEach(cleanup);

test("names a text filter and preserves its change payload", () => {
  const onChange = vi.fn<() => void>();
  render(
    <FilterTextInput
      field={{ id: "name", label: "Partner name", type: "text" }}
      operator="contains"
      value="Ada"
      onChange={onChange}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Partner name" }), {
    target: { value: "Grace" },
  });
  expect(onChange).toHaveBeenCalledWith("Grace");
});

describe.each([
  ["Age", FilterNumberInput, "number"],
  ["Gift amount", FilterCurrencyInput, "currency"],
] as const)("%s (%s)", (label, Input, type) => {
  it(`names the ${type} filter and preserves an empty editing draft`, () => {
    const onChange = vi.fn<() => void>();
    render(
      <Input
        field={{ id: "value", label, type }}
        operator="equals"
        value={10}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByRole("spinbutton", { name: label }), {
      target: { value: "" },
    });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it(`distinguishes both ${type} range ends and preserves the opposite value`, () => {
    const onChange = vi.fn<() => void>();
    render(
      <Input
        field={{ id: "value", label, type }}
        operator="between"
        value={{ min: 10, max: 20 }}
        onChange={onChange}
      />,
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: `${label} minimum` }),
      { target: { value: "5" } },
    );
    expect(onChange).toHaveBeenLastCalledWith({ min: 5, max: 20 });
    fireEvent.change(
      screen.getByRole("spinbutton", { name: `${label} maximum` }),
      { target: { value: "" } },
    );
    expect(onChange).toHaveBeenLastCalledWith({ min: 10, max: null });
  });
});

async function startRenamingSavedView() {
  const { SavedFilters } =
    await import("../../../../packages/ui/components/shadcn/data-table/filters/saved-filters");

  const { createEmptyFilterState } =
    await import("../../../../packages/ui/components/shadcn/data-table/filters/types");

  const onUpdate =
    vi.fn<(id: string, name: string, description?: string) => void>();

  const onDelete = vi.fn<(id: string) => void>();
  const noop = () => {};

  render(
    <SavedFilters
      savedFilters={[
        {
          id: "view-1",
          name: "Current partners",
          filter: createEmptyFilterState(),
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ]}
      currentFilter={createEmptyFilterState()}
      onApplyFilter={noop}
      onSaveFilter={noop}
      onDeleteFilter={onDelete}
      onUpdateFilter={onUpdate}
      onSetDefault={noop}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Saved Views/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Open actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

  const name = await screen.findByRole("textbox", {
    name: "Rename saved view",
  });

  return { name, onUpdate, onDelete };
}

test("names and focuses saved-view renaming while preserving the update payload", async () => {
  const { name, onUpdate } = await startRenamingSavedView();

  await waitFor(() => expect(document.activeElement).toBe(name));
  fireEvent.change(name, { target: { value: " Active partners " } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm rename" }));
  expect(onUpdate).toHaveBeenCalledWith("view-1", "Active partners", undefined);
});

test("shows an X to cancel renaming a saved view and reserves trash for Delete", async () => {
  const { name, onUpdate, onDelete } = await startRenamingSavedView();
  fireEvent.change(name, { target: { value: "Discarded draft" } });

  const cancel = screen.getByRole("button", { name: "Cancel rename" });
  expect(cancel.querySelector("svg.lucide-x")).toBeTruthy();
  fireEvent.click(cancel);
  expect(screen.getByRole("button", { name: "Current partners" })).toBeTruthy();
  expect(onUpdate).not.toHaveBeenCalled();
  expect(onDelete).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Open actions" }));
  const remove = await screen.findByRole("menuitem", { name: "Delete" });
  expect(remove.querySelector("svg.lucide-trash")).toBeTruthy();
  fireEvent.click(remove);
  expect(onDelete).toHaveBeenCalledExactlyOnceWith("view-1");
});

test("forwards native accessible names through input-group public controls", async () => {
  const { InputGroup, InputGroupInput, InputGroupTextarea } =
    await import("../../../../packages/ui/components/shadcn/input-group");

  const onChange = vi.fn<() => void>();
  render(
    <>
      <InputGroup>
        <InputGroupInput aria-label="Find views" onChange={onChange} />
      </InputGroup>
      <InputGroup>
        <InputGroupTextarea aria-label="View notes" />
      </InputGroup>
    </>,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Find views" }), {
    target: { value: "Active" },
  });
  expect(onChange).toHaveBeenCalledOnce();
  expect(screen.getByRole("textbox", { name: "View notes" }).tagName).toBe(
    "TEXTAREA",
  );
});

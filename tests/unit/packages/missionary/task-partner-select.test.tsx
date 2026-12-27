// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { ReactStore } from "../../../../node_modules/.bun/node_modules/@base-ui/utils/store/ReactStore.mjs";
import { z } from "zod";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import { TaskPartnerSelect } from "../../../../packages/missionary/components/task-partner-select";

import type { Task } from "../../../../packages/missionary/types";

const failures: unknown[] = [];

function observeSelection() {
  const registrations = vi.spyOn(ReactStore.prototype, "useContextCallback");

  return (value: string | null) => {
    const selectedPartner = z.object({
      state: z.object({ selectedValue: z.literal("second") }),
    });

    const registration = registrations.mock.calls.findLast(
      ([name], index) =>
        name === "setSelectedValue" &&
        selectedPartner.safeParse(registrations.mock.contexts[index]).success,
    );

    const select = z
      .function({ input: [z.string().nullable(), z.unknown()] })
      .parse(registration?.[1]);

    act(() => {
      select(value, {
        reason: "none",
        event: new Event("change"),
        cancel() {},
        allowPropagation() {},
        isCanceled: false,
        isPropagationAllowed: false,
        trigger: undefined,
      });
    });
  };
}

const firstDonor = {
  id: "first",
  name: "Alex Smith",
  email: "first@example.test",
};

const secondDonor = {
  id: "second",
  name: "Alex Smith",
  email: "second@example.test",
};

const donors = [firstDonor, secondDonor];

function Example({
  initial = "",
  loading = false,
  onBlur,
}: {
  initial?: string;
  loading?: boolean;
  onBlur?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);

  return (
    <>
      <TaskPartnerSelect
        donors={donors}
        value={value}
        loading={loading}
        onChange={setValue}
        onBlur={onBlur}
        open={open}
        onOpenChange={setOpen}
      />
      <output aria-label="Selected partner ID">{value || "none"}</output>
    </>
  );
}

const scrollDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== "/api/auth/session?profile=1" || init?.method !== "GET") {
        const error = new Error("Unexpected task dialog request");
        failures.push(error);
        throw error;
      }

      return Response.json({ user: null, profile: null }, { status: 401 });
    }),
  );

  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (scrollDescriptor) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      scrollDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }

  assert.deepEqual(failures.splice(0), []);
});

describe("Task partner selection", () => {
  it("uses the task's known donor before the dialog can load its list and still permits explicit clearing", () => {
    const task: Task = {
      id: "task-1",
      donor_id: "second",
      donor: { ...secondDonor, avatar_url: null },
      title: "Follow up",
      task_type: "call",
      status: "not_started",
      priority: "none",
      sort_key: 1,
      is_auto_generated: false,
      created_at: "2026-09-23T00:00:00Z",
      updated_at: "2026-09-23T00:00:00Z",
    };

    const select = observeSelection();
    render(<TaskDialog task={task} open onOpenChange={vi.fn<() => void>()} />);

    const trigger = screen.getByRole("combobox", {
      name: "Partner",
    });

    expect(trigger.textContent).toContain("Alex Smith");
    select(null);
    expect(trigger.textContent).toContain("Alex Smith");
    fireEvent.click(
      screen.getByRole("button", { name: "Clear associated partner" }),
    );
    expect(trigger.textContent).toContain("Select partner (optional)");
  });

  it("keeps a known partner visible through an empty loading or failed donor list", () => {
    const onChange = vi.fn();
    const onBlur = vi.fn();

    const props = {
      donors: [],
      value: "second",
      selectedPartner: secondDonor,
      loading: true,
      onChange,
      onBlur,
      open: false,
      onOpenChange: vi.fn(),
    };

    const view = render(<TaskPartnerSelect {...props} />);
    expect(screen.getByRole("combobox").textContent).toContain("Alex Smith");
    expect(screen.getByRole("combobox").textContent).not.toContain(
      "Select partner (optional)",
    );
    view.rerender(<TaskPartnerSelect {...props} loading={false} />);
    expect(screen.getByRole("combobox").textContent).toContain("Alex Smith");
    expect(onChange).not.toHaveBeenCalled();
    expect(onBlur).not.toHaveBeenCalled();

    view.rerender(
      <TaskPartnerSelect
        {...props}
        loading={false}
        donors={[{ ...secondDonor, name: "Updated partner" }]}
      />,
    );
    expect(screen.getByRole("combobox").textContent).toContain(
      "Updated partner",
    );
  });

  it("distinguishes an unresolved selected ID from an empty optional value", () => {
    const view = render(
      <TaskPartnerSelect
        donors={[]}
        value="unresolved"
        selectedPartner={firstDonor}
        loading
        onChange={vi.fn<() => void>()}
        open={false}
        onOpenChange={vi.fn<() => void>()}
      />,
    );

    expect(screen.getByRole("combobox").textContent).toContain(
      "Selected partner",
    );
    expect(screen.getByRole("combobox").textContent).not.toContain(
      "Alex Smith",
    );
    view.rerender(
      <TaskPartnerSelect
        donors={[]}
        value=""
        selectedPartner={firstDonor}
        loading={false}
        onChange={vi.fn<() => void>()}
        open={false}
        onOpenChange={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByRole("combobox").textContent).toContain(
      "Select partner (optional)",
    );
  });

  it("ignores an implicit null without changing the value or marking the field touched", () => {
    const onBlur = vi.fn<() => void>();
    const select = observeSelection();
    render(<Example initial="second" onBlur={onBlur} />);
    select(null);
    expect(screen.getByLabelText("Selected partner ID").textContent).toBe(
      "second",
    );
    expect(onBlur).not.toHaveBeenCalled();
  });

  it("does not treat a redundant non-item callback as deliberate deselection", () => {
    const onBlur = vi.fn<() => void>();
    const select = observeSelection();
    render(<Example initial="second" onBlur={onBlur} />);
    select("second");
    expect(screen.getByLabelText("Selected partner ID").textContent).toBe(
      "second",
    );
    expect(onBlur).not.toHaveBeenCalled();
  });

  it("selects the correct stable ID by keyboard when names are duplicated", async () => {
    render(<Example />);
    fireEvent.click(screen.getByRole("combobox"));
    const input = await screen.findByPlaceholderText("Search partners...");
    fireEvent.change(input, { target: { value: "Alex" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    fireEvent.keyDown(input, { key: "End" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(screen.getByLabelText("Selected partner ID").textContent).toBe(
        "second",
      ),
    );
  });

  it("clears with a named button outside the selection trigger", async () => {
    const onBlur = vi.fn<() => void>();
    render(<Example initial="second" onBlur={onBlur} />);

    const clear = screen.getByRole("button", {
      name: "Clear associated partner",
    });

    expect(clear.parentElement?.closest("button")).toBeNull();
    fireEvent.click(clear);
    expect(screen.getByLabelText("Selected partner ID").textContent).toBe(
      "none",
    );
    expect(onBlur).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("combobox")),
    );
  });

  it("announces a search with no matching partners", async () => {
    render(<Example />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(await screen.findByPlaceholderText("Search partners..."), {
      target: { value: "missing partner" },
    });
    await expect(screen.findByText("No partners found.")).resolves.toBeTruthy();
  });

  it.each(["quinones", "  QUIÑONES ", "Quin\u0303ones"])(
    "finds a partner with or without accents, typed as %j",
    async (typed) => {
      render(
        <TaskPartnerSelect
          donors={[
            { id: "ana", name: "Ana Quiñones", email: "ana@example.test" },
            { id: "jose", name: "Jose Quinones", email: "jose@example.test" },
            { id: "eva", name: "Eva Quintero", email: "eva@example.test" },
          ]}
          value=""
          loading={false}
          onChange={vi.fn<(id: string) => void>()}
          open
          onOpenChange={vi.fn<(open: boolean) => void>()}
        />,
      );
      fireEvent.change(
        await screen.findByPlaceholderText("Search partners..."),
        { target: { value: typed } },
      );
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("option")
            .map((option) => /Ana|Jose|Eva/.exec(option.textContent)?.[0]),
        ).toEqual(["Ana", "Jose"]),
      );
    },
  );

  it("searches email and allows deselecting the current partner", async () => {
    render(<Example initial="second" />);
    fireEvent.click(screen.getByRole("combobox"));
    const input = await screen.findByPlaceholderText("Search partners...");
    fireEvent.change(input, { target: { value: "second@example.test" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    const option = screen.getByRole("option");
    expect(option.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(option);
    await waitFor(() =>
      expect(screen.getByLabelText("Selected partner ID").textContent).toBe(
        "none",
      ),
    );
  });
});

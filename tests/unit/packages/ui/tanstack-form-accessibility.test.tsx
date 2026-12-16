// @vitest-environment jsdom

import { runDetached } from "../../../../packages/ui/lib/detached";
import { useAsymForm } from "@asym/ui/components/shadcn/tanstack-form";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

function FormExample() {
  const form = useAsymForm({
    defaultValues: {
      name: "",
      amount: 1,
      notes: "",
      frequency: "monthly",
      enabled: false,
    },
  });

  return (
    <form.AppForm>
      <form.AppField
        name="name"
        validators={{
          onBlur: ({ value }) => (value ? undefined : "Name is required"),
        }}
      >
        {(field) => (
          <field.TextField
            label="Full name"
            description="Enter your full name"
          />
        )}
      </form.AppField>
      <form.AppField name="amount">
        {(field) => <field.NumberField id="custom-amount" label="Amount" />}
      </form.AppField>
      <button type="button" onClick={() => form.setFieldValue("amount", -2)}>
        Set amount
      </button>
      <form.AppField name="notes">
        {(field) => <field.TextareaField label="Notes" />}
      </form.AppField>
      <form.AppField name="frequency">
        {(field) => (
          <field.SelectField
            label="Frequency"
            options={[
              { value: "monthly", label: "Every month" },
              { value: "once", label: "One time" },
            ]}
          />
        )}
      </form.AppField>
      <form.AppField name="enabled">
        {(field) => <field.SwitchField label="Enabled" />}
      </form.AppField>
    </form.AppForm>
  );
}

function PendingFormExample({ onSubmit }: { onSubmit: () => Promise<void> }) {
  const form = useAsymForm({ defaultValues: { name: "Conrad" }, onSubmit });

  return (
    <form.AppForm>
      <form
        aria-label="Pending contract"
        onSubmit={(event) => {
          event.preventDefault();
          runDetached(form.handleSubmit());
        }}
      >
        <form.AppField name="name">
          {(field) => <field.TextField label="Name" />}
        </form.AppField>
        <form.SubmitButton pendingChildren="Saving changes">
          Save changes
        </form.SubmitButton>
      </form>
    </form.AppForm>
  );
}

afterEach(cleanup);

function SwitchExample() {
  const form = useAsymForm({ defaultValues: { inspector: true } });

  return (
    <form.AppForm>
      <form.AppField name="inspector">
        {(field) => (
          <field.SwitchField
            label="Inspector"
            description="Show document state beside the form."
          />
        )}
      </form.AppField>
    </form.AppForm>
  );
}

describe("shared form accessible relationships", () => {
  it("follows external number changes and restores a required amount when cleared", () => {
    render(<FormExample />);

    const amount = screen.getByRole("textbox", { name: "Amount" });

    expect(amount).toHaveProperty("value", "1");
    fireEvent.click(screen.getByRole("button", { name: "Set amount" }));
    expect(amount).toHaveProperty("value", "-2");
    fireEvent.change(amount, { target: { value: "" } });
    fireEvent.blur(amount);
    expect(amount).toHaveProperty("value", "-2");
  });

  it("keeps a switch's description under its label, with the switch beside them", () => {
    render(<SwitchExample />);
    const control = screen.getByRole("switch", { name: "Inspector" });

    const description = screen.getByText(
      "Show document state beside the form.",
    );

    const label = screen.getByText("Inspector");
    const content = description.closest('[data-slot="field-content"]');
    expect(content).toBeTruthy();
    expect(content?.contains(label)).toBe(true);
    expect(content?.contains(control)).toBe(false);
    expect(control.getAttribute("aria-describedby")).toContain(description.id);
  });

  it("natively disables pending submit controls and suppresses repeat clicks and form submissions", async () => {
    let complete!: () => void;

    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );

    render(<PendingFormExample onSubmit={onSubmit} />);
    const button = screen.getByRole("button", { name: "Save changes" });
    button.focus();
    fireEvent.click(button);

    const pending = await screen.findByRole("button", {
      name: "Saving changes",
    });

    expect(pending.getAttribute("aria-disabled")).not.toBe("true");
    expect(pending.hasAttribute("disabled")).toBe(true);
    fireEvent.click(pending);
    fireEvent.submit(screen.getByRole("form", { name: "Pending contract" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    await act(async () => {
      complete();
    });
    expect(
      screen
        .getByRole("button", { name: "Save changes" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it.each([
    ["textbox", "Full name"],
    ["textbox", "Amount"],
    ["textbox", "Notes"],
    ["combobox", "Frequency"],
    ["switch", "Enabled"],
  ])("labels the %s control %s", (role, name) => {
    render(<FormExample />);
    const control = screen.getByRole(role, { name });
    // Base UI Switch labels both its focusable root and hidden form input.
    expect(screen.getAllByLabelText(name)).toContain(control);
    expect(control.id).not.toBe("");
  });

  it("keeps the custom id on the Amount textbox", () => {
    render(<FormExample />);
    const control = screen.getByRole("textbox", { name: "Amount" });
    expect(control.id).toBe("custom-amount");
  });

  it("links visible validation errors and descriptions, then removes resolved errors", async () => {
    const { container } = render(<FormExample />);
    const input = container.querySelector('input[name="name"]');
    assert.instanceOf(input, HTMLInputElement);
    fireEvent.blur(input);
    const error = await screen.findByRole("alert");
    expect(error.textContent).toBe("Name is required");
    expect(error.id).toBe(input.getAttribute("aria-errormessage"));
    const describedBy = input.getAttribute("aria-describedby");
    assert.isNotNull(describedBy);
    const descriptionIds = describedBy.split(" ");
    expect(
      descriptionIds.map(
        (id) => document.querySelector(`[id="${CSS.escape(id)}"]`)?.textContent,
      ),
    ).toEqual(["Enter your full name", "Name is required"]);
    expect(input.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(input, { target: { value: "Blake" } });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(input.hasAttribute("aria-errormessage")).toBe(false);
    expect(input.getAttribute("aria-invalid")).toBe("false");
    const descriptionId = input.getAttribute("aria-describedby");
    assert.isNotNull(descriptionId);
    expect(
      document.querySelector(`[id="${CSS.escape(descriptionId)}"]`)
        ?.textContent,
    ).toBe("Enter your full name");
  });

  it("names the select and its open listbox after the field label, not the selected value", async () => {
    render(<FormExample />);
    const trigger = screen.getByRole("combobox", { name: "Frequency" });
    const label = screen.getByText("Frequency");
    expect(trigger.getAttribute("aria-labelledby")).toBe(label.id);
    fireEvent.click(trigger);
    const listbox = await screen.findByRole("listbox", { name: "Frequency" });
    expect(listbox.getAttribute("aria-labelledby")).toBe(label.id);
  });

  it("renders the selected option label before the select first opens", () => {
    render(<FormExample />);
    expect(screen.getByRole("combobox").textContent).toContain("Every month");
  });
});

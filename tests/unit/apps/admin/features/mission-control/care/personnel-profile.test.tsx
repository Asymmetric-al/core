// @vitest-environment jsdom
import type { MemberCarePrivateNote } from "@asym/database/hooks";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ProfileActions,
  ProfileWorkspace,
  CareTextDisplay,
  CareRhythmForm,
} from "../../../../../../../apps/admin/features/mission-control/care/components/PersonnelProfile";
import type { PersonnelProfileProps } from "../../../../../../../apps/admin/features/mission-control/care/components/PersonnelProfile";
import type {
  CarePersonnel,
  ActivityLogEntry,
} from "../../../../../../../apps/admin/features/mission-control/care/types";

configure({ asyncUtilTimeout: 10_000 });

const { log, goal, rhythm, post, pending, goalPending } = vi.hoisted(() => ({
  log: vi.fn<
    React.ComponentProps<typeof ProfileActions>["log"]["mutateAsync"]
  >(),
  goal: vi.fn<
    React.ComponentProps<
      typeof ProfileWorkspace
    >["upsertCareGoal"]["mutateAsync"]
  >(),
  rhythm:
    vi.fn<
      React.ComponentProps<
        typeof CareRhythmForm
      >["upsertRequirement"]["mutateAsync"]
    >(),
  post: vi.fn<
    React.ComponentProps<
      typeof ProfileWorkspace
    >["createThreadPost"]["mutateAsync"]
  >(),
  pending: { value: false },
  goalPending: { value: false },
}));

const editorSurface = {
  edit: ({
    "aria-label": label,
    value,
    onChange,
    placeholder,
    readOnly,
  }: React.ComponentProps<
    NonNullable<React.ComponentProps<typeof ProfileWorkspace>["RichTextEditor"]>
  >) => (
    <textarea
      aria-label={label}
      placeholder={placeholder}
      readOnly={readOnly}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
  show: ({
    value,
    size,
    imagePolicy,
  }: React.ComponentProps<React.ContextType<typeof CareTextDisplay>>) => (
    <div
      data-testid="rich-viewer"
      data-size={size ?? "responsive"}
      data-image-policy={imagePolicy ?? "default"}
    >
      {value}
    </div>
  ),
};

function Rhythm(
  props: Omit<React.ComponentProps<typeof CareRhythmForm>, "upsertRequirement">,
) {
  return (
    <CareRhythmForm
      {...props}
      upsertRequirement={{ mutateAsync: rhythm, isPending: false }}
    />
  );
}

function SealedFixture() {
  return <p>Sealed fixture</p>;
}

function PersonnelProfile(props: PersonnelProfileProps) {
  return (
    <CareTextDisplay value={editorSurface.show}>
      <ProfileWorkspace
        RichTextEditor={editorSurface.edit}
        {...props}
        createThreadPost={{ mutateAsync: post, isPending: pending.value }}
        createPrivateNote={{ mutateAsync: post, isPending: pending.value }}
        upsertCareGoal={{ mutateAsync: goal, isPending: goalPending.value }}
        Rhythm={Rhythm}
        SealedCases={SealedFixture}
      />
    </CareTextDisplay>
  );
}

function PersonnelProfileActions({ personnel }: { personnel: CarePersonnel }) {
  return (
    <ProfileActions
      personnel={personnel}
      setManualAttention={{ mutateAsync: vi.fn(), isPending: false }}
      log={{ mutateAsync: log, isPending: pending.value }}
    />
  );
}

const person: CarePersonnel = {
  id: "member",
  name: "Name not set",
  nameMissing: true,
  initials: "",
  role: "Nurse",
  location: "Kenya",
  timezone: "UTC",
  region: "Africa",
  status: "Healthy",
  lastCheckIn: null,
  healthSignals: {
    emotional: null,
    spiritual: null,
    physical: null,
    financial: null,
  },
  careGaps: ["Duplicate title"],
};

const entry = (
  id: string,
  kind: "thread" | "activity",
  content: string,
  date = "2026-10-01",
): ActivityLogEntry => ({
  id,
  kind,
  content,
  date,
  personnelId: person.id,
  type: "Pastoral Note",
  authorId: "staff",
  authorName: "Staff",
  isPrivate: false,
});

function privateNote(
  id: string,
  content: string,
): ActivityLogEntry & MemberCarePrivateNote {
  return { ...entry(id, "activity", content), isPrivate: true };
}

beforeEach(() => {
  vi.clearAllMocks();
  pending.value = false;
  goalPending.value = false;
  post.mockResolvedValue({ id: "post-1" });
  log.mockResolvedValue({ id: "log-1" });
  goal.mockResolvedValue({ id: "goal-1" });
  rhythm.mockResolvedValue({ id: "rhythm-1" });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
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
  vi.unstubAllGlobals();
});

test.each([
  ["Care thread", "Care thread update"],
  ["Private notes", "Private care note"],
])(
  "protects the %s draft while saving and keeps it after failure",
  async (section, label) => {
    post.mockRejectedValueOnce(new Error("Offline"));

    const { rerender } = render(
      <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
    );

    fireEvent.click(screen.getByRole("tab", { name: section }));
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: "Please follow up next week." },
    });
    pending.value = true;
    rerender(
      <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>(label).readOnly).toBe(
      true,
    );
    pending.value = false;
    rerender(
      <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: section === "Care thread" ? "Post update" : "Save note",
      }),
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith({
        personnelId: person.id,
        content: "Please follow up next week.",
      }),
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>(label).value).toBe(
      "Please follow up next week.",
    );
  },
);

test("locks the contact fields while a contact is being saved", () => {
  const { rerender } = render(<PersonnelProfileActions personnel={person} />);
  fireEvent.click(screen.getByRole("button", { name: "Log contact" }));
  pending.value = true;
  rerender(<PersonnelProfileActions personnel={person} />);
  expect(
    screen.getByLabelText<HTMLTextAreaElement>("Contact note").disabled,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("combobox", {
      name: "Contact type",
    }).disabled,
  ).toBe(true);
});

test.each([
  ["Care thread", "Care thread update", "Post update"],
  ["Private notes", "Private care note", "Save note"],
])(
  "keeps the %s draft across sections and clears it only after saving",
  async (section, label, action) => {
    render(
      <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: section }));
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: "Keep this draft." },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    fireEvent.click(screen.getByRole("tab", { name: section }));
    expect(screen.getByLabelText<HTMLTextAreaElement>(label).value).toBe(
      "Keep this draft.",
    );
    fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLTextAreaElement>(label).value).toBe(""),
    );
    expect(post).toHaveBeenCalledWith({
      personnelId: person.id,
      content: "Keep this draft.",
    });
  },
);

test("opens a contact form instead of fabricating a check-in; retains notes after failure", async () => {
  log.mockRejectedValueOnce(new Error("Offline"));
  render(<PersonnelProfileActions personnel={person} />);
  fireEvent.click(screen.getByRole("button", { name: "Log contact" }));
  expect(log).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("Record contact with this worker.");
  fireEvent.change(within(dialog).getByLabelText("Contact note"), {
    target: { value: "  We spoke about rest.  " },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Log contact" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("could not"),
  );
  expect(
    screen.getByLabelText<HTMLTextAreaElement>("Contact note").value,
  ).toContain("We spoke about rest.");
  expect(log).toHaveBeenCalledWith({
    personnelId: "member",
    type: "Check-in",
    content: "We spoke about rest.",
  });
});

test("replaces both identically named care needs when the profile refreshes", () => {
  const profile = (careGaps: string[]) => (
    <PersonnelProfile
      personnel={{ ...person, careGaps }}
      activities={[]}
      privateNotes={[]}
    />
  );

  const { rerender } = render(profile(["Call home", "Call home"]));
  expect(screen.getAllByText("Call home")).toHaveLength(2);

  rerender(profile(["Arrange a visit"]));
  expect(screen.queryByText("Call home")).toBeNull();
  expect(screen.getByText("Arrange a visit")).toBeTruthy();
});

test("shows unassessed signals without meters and keeps plain contact text literal", () => {
  const json = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Readable words" }],
      },
    ],
  });

  render(
    <PersonnelProfile
      personnel={person}
      activities={[
        entry("one", "activity", "<not markup>\nSecond line"),
        entry("two", "activity", json),
      ]}
      privateNotes={[]}
    />,
  );
  expect(
    screen.getByText("No wellbeing assessment has been recorded."),
  ).toBeTruthy();
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.getByText("Readable words")).toBeTruthy();
  expect(screen.getByText(/<not markup>/)).toBeTruthy();
});

test("keeps four 50s visible without presenting defaults as an assessment", () => {
  render(
    <PersonnelProfile
      personnel={{
        ...person,
        healthSignals: {
          emotional: 50,
          spiritual: 50,
          physical: 50,
          financial: 50,
        },
      }}
      activities={[]}
      privateNotes={[]}
    />,
  );

  const signals = within(
    screen.getByRole("region", { name: "Health signals" }),
  );

  expect(signals.getByText(/match the default/i)).toBeTruthy();
  expect(signals.getAllByText("50")).toHaveLength(4);
  expect(signals.queryByRole("meter")).toBeNull();
  expect(signals.queryByText(/recorded wellbeing assessments/i)).toBeNull();
  expect(signals.queryByText(/no wellbeing assessment/i)).toBeNull();
});

test("keeps a 50 alongside other scores and missing signals", () => {
  render(
    <PersonnelProfile
      personnel={{
        ...person,
        healthSignals: {
          emotional: 50,
          spiritual: 0,
          physical: 76,
          financial: null,
        },
      }}
      activities={[]}
      privateNotes={[]}
    />,
  );

  const signals = within(
    screen.getByRole("region", { name: "Health signals" }),
  );

  expect(signals.queryByText(/match the default/i)).toBeNull();
  expect(signals.getAllByRole("meter")).toHaveLength(3);
  expect(
    signals
      .getByRole("meter", { name: "Emotional health" })
      .getAttribute("aria-valuetext"),
  ).toBe("50 out of 100");
  expect(signals.getByText("Not assessed")).toBeTruthy();
});

test("reads legacy HTML activity as plain text without rendering stored markup", () => {
  const { container } = render(
    <PersonnelProfile
      personnel={person}
      activities={[
        entry(
          "legacy",
          "activity",
          '<p>Rest &amp; family.</p><p>Call <strong>next week</strong>.<br>Bring notes.</p><script>alert("unsafe")</script><img src="x" onerror="alert(1)">',
        ),
      ]}
      privateNotes={[]}
    />,
  );

  const text = screen.getByText(/Rest & family/);
  expect(text.textContent).toBe(
    "Rest & family.\nCall next week.\nBring notes.",
  );
  expect(container.querySelector("script, img")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  expect(
    within(screen.getByRole("region", { name: "Activity" })).getByText(
      /Rest & family/,
    ),
  ).toBeTruthy();
});

test("shows only thread posts oldest first and rejects empty editor documents", () => {
  render(
    <PersonnelProfile
      personnel={person}
      activities={[
        entry("new", "thread", "New post", "2026-10-02"),
        entry("contact", "activity", "Contact only"),
        entry("old", "thread", "Old post"),
      ]}
      privateNotes={[]}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care thread" }));
  const panel = screen.getByRole("region", { name: "Care thread" });
  expect(within(panel).queryByText("Contact only")).toBeNull();
  const posts = within(panel).getAllByText(/^(Old|New) post$/);
  expect(posts.map((element) => element.textContent)).toEqual([
    "Old post",
    "New post",
  ]);
  fireEvent.change(screen.getByLabelText("Care thread update"), {
    target: { value: '{"type":"doc","content":[{"type":"paragraph"}]}' },
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Post update" })
      .disabled,
  ).toBe(true);
});

test("keeps thread posts and private notes in compact type at every width", () => {
  const json = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Rich words" }] },
    ],
  });

  render(
    <PersonnelProfile
      personnel={person}
      activities={[entry("post", "thread", json)]}
      privateNotes={[privateNote("note", json)]}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care thread" }));
  fireEvent.click(screen.getByRole("tab", { name: "Private notes" }));
  const viewers = screen.getAllByTestId("rich-viewer");
  expect(viewers.length).toBeGreaterThanOrEqual(2);

  for (const viewer of viewers) {
    expect(viewer.getAttribute("data-size")).toBe("sm");
  }
});

test("selects and clears a goal target date with the shared calendar", async () => {
  render(
    <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
  fireEvent.change(screen.getByLabelText("Add a goal"), {
    target: { value: "Plan rest" },
  });
  fireEvent.click(screen.getByLabelText("Target date (optional)"));
  const dialog = await screen.findByRole("dialog", { name: "Target date" });

  const day = within(dialog)
    .getAllByRole("button")
    .find(
      (button) =>
        button.textContent === "15" && !button.hasAttribute("data-outside"),
    );

  expect(day).toBeTruthy();
  assert.isDefined(day);
  fireEvent.click(day);
  expect(
    screen.getByLabelText("Target date (optional)").textContent,
  ).not.toContain("Select date");
  fireEvent.click(screen.getByLabelText("Target date (optional)"));
  fireEvent.click(
    within(
      await screen.findByRole("dialog", { name: "Target date" }),
    ).getByRole("button", { name: "Clear date" }),
  );
  expect(screen.getByLabelText("Target date (optional)").textContent).toContain(
    "Select date",
  );
  fireEvent.click(screen.getByLabelText("Target date (optional)"));
  const reopened = await screen.findByRole("dialog", { name: "Target date" });

  const reopenedDay = within(reopened)
    .getAllByRole("button")
    .find(
      (button) =>
        button.textContent === "15" && !button.hasAttribute("data-outside"),
    );

  assert.isDefined(reopenedDay);
  fireEvent.click(reopenedDay);
  fireEvent.click(screen.getByRole("button", { name: "Add goal" }));
  const now = new Date();
  await waitFor(() =>
    expect(goal).toHaveBeenCalledWith({
      personnelId: person.id,
      title: "Plan rest",
      status: "active",
      targetDate: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-15`,
    }),
  );
  expect(screen.getByLabelText("Target date (optional)").textContent).toContain(
    "Select date",
  );
});

test("uses real goal IDs and updates the selected saved cadence", async () => {
  render(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[]}
      goals={[
        {
          id: "goal-1",
          personnelId: "member",
          title: "Rest",
          status: "active",
          targetDate: "2026-12-01",
        },
        {
          id: "goal-2",
          personnelId: "member",
          title: "Rest",
          status: "completed",
        },
      ]}
      requirements={[
        {
          id: "cadence-1",
          personnelId: "member",
          activityType: "Check-in",
          intervalDays: 14,
          notes: "Fortnightly",
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
  expect(
    within(screen.getByRole("region", { name: "Care plan" })).queryByText(
      "Duplicate title",
    ),
  ).toBeNull();
  expect(screen.getAllByText("Rest")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Mark done Rest" }));
  await waitFor(() =>
    expect(goal).toHaveBeenCalledWith({
      personnelId: "member",
      id: "goal-1",
      title: "Rest",
      status: "completed",
      targetDate: "2026-12-01",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Reopen Rest" }));
  await waitFor(() =>
    expect(goal).toHaveBeenCalledWith(
      expect.objectContaining({ id: "goal-2", status: "active" }),
    ),
  );
  expect(screen.getByLabelText<HTMLInputElement>("Every (days)").value).toBe(
    "14",
  );
  fireEvent.change(screen.getByLabelText("Every (days)"), {
    target: { value: "21" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Update schedule" }));
  await waitFor(() =>
    expect(rhythm).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cadence-1", intervalDays: 21 }),
    ),
  );
  expect(screen.getByLabelText("Target date (optional)")).toBeTruthy();
});

test("names each goal button after its goal and keeps the pressed one focusable while saving", () => {
  const goals = [
    {
      id: "goal-1",
      personnelId: "member",
      title: "Rest",
      status: "active" as const,
    },
    {
      id: "goal-2",
      personnelId: "member",
      title: "Visit the clinic",
      status: "completed" as const,
    },
  ];

  const view = render(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[]}
      goals={goals}
    />,
  );

  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
  const markDone = screen.getByRole("button", { name: "Mark done Rest" });
  expect(markDone.textContent).toBe("Mark done");
  expect(
    screen.getByRole("button", { name: "Reopen Visit the clinic" }).textContent,
  ).toBe("Reopen");

  act(() => markDone.focus());
  fireEvent.click(markDone);
  goalPending.value = true;
  view.rerender(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[]}
      goals={goals}
    />,
  );
  expect(markDone.hasAttribute("disabled")).toBe(false);
  expect(markDone.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(markDone);
});

test("builds a goal button's name from its visible text and the goal's title, not from a label attribute", () => {
  const goals = [
    {
      id: "goal-record-1",
      personnelId: "member",
      title: "Rest",
      status: "active" as const,
    },
    {
      id: "goal-record-2",
      personnelId: "member",
      title: "Visit the clinic",
      status: "completed" as const,
    },
  ];

  render(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[]}
      goals={goals}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));

  const markDone = screen.getByRole("button", { name: "Mark done Rest" });

  const reopen = screen.getByRole("button", {
    name: "Reopen Visit the clinic",
  });

  expect(markDone.textContent).toBe("Mark done");
  expect(reopen.textContent).toBe("Reopen");

  const list = markDone.closest("ul");
  assert.isNotNull(list);
  expect(list.contains(reopen)).toBe(true);
  expect(list.querySelectorAll("[aria-label]")).toHaveLength(0);

  const attributes = [...list.querySelectorAll("*")].flatMap((element) =>
    [...element.attributes].map((attribute) => attribute.value),
  );

  for (const { id, title } of goals) {
    expect(attributes.filter((value) => value.includes(title))).toEqual([]);
    expect(attributes.filter((value) => value.includes(id))).toEqual([]);
  }

  const ids = [...list.querySelectorAll("[id]")].map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("keeps focus on a completed goal's button when the list moves it to the end", async () => {
  const careGoal = (title: string, status: "active" | "completed") => ({
    id: `goal-${title}`,
    personnelId: "member",
    title,
    status,
  });

  const view = render(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[]}
      goals={[careGoal("Rest", "active"), careGoal("Other", "active")]}
    />,
  );

  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
  const markDone = screen.getByRole("button", { name: "Mark done Rest" });
  act(() => markDone.focus());
  fireEvent.click(markDone);
  const moves: number[] = [];
  const list = markDone.closest("ul");
  assert.isNotNull(list);
  new MutationObserver((records) =>
    records.forEach((record) => {
      moves.push(record.removedNodes.length);
    }),
  ).observe(list, { childList: true });
  view.rerender(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[]}
      goals={[careGoal("Rest", "completed"), careGoal("Other", "active")]}
    />,
  );
  const reopen = screen.getByRole("button", { name: "Reopen Rest" });
  await Promise.resolve();
  // The keyed reorder really detaches the row; React DOM refocuses it after the commit.
  expect(moves).toContain(1);
  expect(reopen).toBe(markDone);
  expect(screen.getAllByRole("listitem").at(-1)?.contains(reopen)).toBe(true);
  expect(document.activeElement).toBe(reopen);
});

test("says what is wrong with the contact interval and lets Add schedule show it", async () => {
  render(
    <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
  const days = screen.getByLabelText<HTMLInputElement>("Every (days)");
  const add = screen.getByRole("button", { name: "Add schedule" });
  const message = "Enter a whole number of days, 1 or more.";

  fireEvent.change(days, { target: { value: "" } });
  expect(screen.queryByText(message)).toBeNull();
  expect(add.hasAttribute("disabled")).toBe(false);
  fireEvent.click(add);
  expect(rhythm).not.toHaveBeenCalled();
  const error = screen.getByText(message);
  expect(days.getAttribute("aria-invalid")).toBe("true");
  expect(days.getAttribute("aria-describedby")).toBe(error.id);
  expect(document.activeElement).toBe(days);

  fireEvent.change(days, { target: { value: "2.5" } });
  expect(screen.getByText(message)).toBeTruthy();
  fireEvent.change(days, { target: { value: "7" } });
  expect(screen.queryByText(message)).toBeNull();
  expect(days.hasAttribute("aria-invalid")).toBe(false);
  expect(days.hasAttribute("aria-describedby")).toBe(false);
  fireEvent.click(add);
  await waitFor(() =>
    expect(rhythm).toHaveBeenCalledWith(
      expect.objectContaining({ intervalDays: 7 }),
    ),
  );
});

test("shows the contact interval error once the field is left invalid", () => {
  render(
    <PersonnelProfile personnel={person} activities={[]} privateNotes={[]} />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Care plan" }));
  const days = screen.getByLabelText("Every (days)");
  fireEvent.change(days, { target: { value: "-3" } });
  fireEvent.blur(days);
  expect(
    screen.getByText("Enter a whole number of days, 1 or more."),
  ).toBeTruthy();
  expect(days.getAttribute("aria-invalid")).toBe("true");
});

test("reads legacy private-note HTML without changing literal angle brackets", () => {
  render(
    <PersonnelProfile
      personnel={person}
      activities={[]}
      privateNotes={[
        privateNote(
          "html",
          "<p>A &amp; B</p><p>Second paragraph</p><script>bad()</script>",
        ),
        privateNote("literal", "Keep <person> and 2 < 3"),
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Private notes" }));
  expect(screen.getByText(/A & B/).textContent).toBe("A & B\nSecond paragraph");
  expect(screen.getByText("Keep <person> and 2 < 3")).toBeTruthy();
  expect(screen.queryByText(/bad\(\)/)).toBeNull();
});

test("preserves literal <img> text in saved care activities and detects HTML entity-encoded custody src attributes", () => {
  const custodyId = "33333333-3333-4333-8333-333333333333";
  const literalImgText = "Explained <img> tags & Outlook rendering";
  const encodedCustodyHtml = `<p>Encoded</p><img alt="encoded-photo" src="/api/media/${custodyId}?variant&#61;w320"/>`;
  render(
    <PersonnelProfile
      personnel={person}
      activities={[
        entry("literal-img", "activity", literalImgText),
        entry("encoded-custody", "activity", encodedCustodyHtml),
      ]}
      privateNotes={[]}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  const activityPanel = screen.getByRole("region", { name: "Activity" });
  expect(within(activityPanel).getByText(literalImgText)).toBeTruthy();
  const viewer = within(activityPanel).getByTestId("rich-viewer");
  expect(viewer.textContent).toBe(encodedCustodyHtml);
  expect(viewer.getAttribute("data-image-policy")).toBe("care");
});

test("renders imported custody HTML images through RichTextViewer across care thread, care activities, and private notes", () => {
  const custodyId = "33333333-3333-4333-8333-333333333333";
  const threadHtml = `<p>Thread note</p><img alt="thread-photo" src="/api/media/${custodyId}"/>`;
  const activityHtml = `<p>Visit photo</p><img alt="visit-photo" src="/api/media/${custodyId}?variant="/>`;
  const privateHtml = `<p>Private photo</p><img alt="private-photo" src="/admin/api/media/${custodyId}?variant=w960"/>`;
  render(
    <PersonnelProfile
      personnel={person}
      activities={[
        entry("thread-html", "thread", threadHtml),
        entry("activity-html", "activity", activityHtml),
      ]}
      privateNotes={[privateNote("private-html", privateHtml)]}
    />,
  );
  const overviewPanel = screen.getByRole("region", { name: "Recent activity" });
  const overviewViewer = within(overviewPanel).getByTestId("rich-viewer");
  expect(overviewViewer.textContent).toBe(activityHtml);
  expect(overviewViewer.getAttribute("data-size")).toBe("sm");
  expect(overviewViewer.getAttribute("data-image-policy")).toBe("care");

  fireEvent.click(screen.getByRole("tab", { name: "Care thread" }));
  const threadPanel = screen.getByRole("region", { name: "Care thread" });
  const threadViewer = within(threadPanel).getByTestId("rich-viewer");
  expect(threadViewer.textContent).toBe(threadHtml);
  expect(threadViewer.getAttribute("data-size")).toBe("sm");
  expect(threadViewer.getAttribute("data-image-policy")).toBe("care");

  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  const activityPanel = screen.getByRole("region", { name: "Activity" });
  const activityViewer = within(activityPanel).getByTestId("rich-viewer");
  expect(activityViewer.textContent).toBe(activityHtml);
  expect(activityViewer.getAttribute("data-size")).toBe("sm");
  expect(activityViewer.getAttribute("data-image-policy")).toBe("care");

  fireEvent.click(screen.getByRole("tab", { name: "Private notes" }));
  const privatePanel = screen.getByRole("region", { name: "Private notes" });
  const privateViewer = within(privatePanel).getByTestId("rich-viewer");
  expect(privateViewer.textContent).toBe(privateHtml);
  expect(privateViewer.getAttribute("data-size")).toBe("sm");
  expect(privateViewer.getAttribute("data-image-policy")).toBe("care");
});

test("reads a TipTap activity's breaks and headings and sends a nested custody image to the viewer", () => {
  const custodyId = "33333333-3333-4333-8333-333333333333";

  const words = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "First" },
          { type: "hardBreak" },
          { type: "text", text: "line" },
        ],
      },
      { type: "heading", content: [{ type: "text", text: "Title" }] },
    ],
  });

  const photo = JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "image", attrs: { src: `/api/media/${custodyId}` } }],
      },
    ],
  });

  render(
    <PersonnelProfile
      personnel={person}
      activities={[
        entry("tiptap-words", "activity", words),
        entry("tiptap-photo", "activity", photo),
      ]}
      privateNotes={[]}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  const activityPanel = screen.getByRole("region", { name: "Activity" });
  expect(within(activityPanel).getByText(/First/).textContent).toBe(
    "First\nline\nTitle",
  );
  expect(within(activityPanel).getByTestId("rich-viewer").textContent).toBe(
    photo,
  );
});

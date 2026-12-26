// @vitest-environment jsdom
import {
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MCProvider } from "@asym/lib/mission-control/context";
import { z } from "zod";

import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";
import { WorkersDirectory } from "../../../../../../apps/admin/features/mission-control/workers/workers-directory";
import type {
  AliasWarning,
  Worker,
} from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const KESTREL = "00000000-0000-4000-8000-00000000c0c1";
const HERON = "00000000-0000-4000-8000-00000000c0c2";

const ALREADY_KNOWN =
  "Core already uses this name for the worker, so people may know it. Choose a different alias, or confirm below.";

const NOT_CONFIRMABLE =
  "This name can't be confirmed as a pseudonym. Choose a different alias.";

const PSEUDONYM =
  "This name is already a pseudonym. It is not the worker's real name.";

const ALIAS_NEEDED = "A restricted or high-risk worker needs a public alias.";

type Reply = { status: number; body: unknown };

function worker(overrides: Partial<Worker> = {}): Worker {
  return {
    assignmentId: KESTREL,
    partyId: "00000000-0000-4000-8000-00000000d0d1",
    displayName: "Worker Kestrel",
    publicAlias: "The Radio Worker",
    securityLevel: "standard",
    securityLevelSource: "manual",
    doNotPublish: false,
    hasLegalIdentity: true,
    hasLogin: true,
    createdAt: "2026-11-26T00:00:00+00:00",
    ...overrides,
  };
}

const page = {
  capabilities: ["safety.restrict_publication"],
  search: "",
  workers: [worker()],
  warnings: [] satisfies AliasWarning[] as AliasWarning[],
  warningsStatus: 200,
};

let client: QueryClient;
let reads: string[] = [];
let posts: { path: string; body: unknown }[] = [];
let postReplies: Reply[] = [];

function refused(code: string, error: string): Reply {
  return { status: 400, body: { error, code } };
}

function answer(path: string): Reply {
  if (path === "/api/admin/workers/alias-warnings") {
    return page.warningsStatus === 200
      ? { status: 200, body: { warnings: page.warnings } }
      : { status: page.warningsStatus, body: { error: "unavailable" } };
  }

  if (path === "/api/admin/workers/fund-names") {
    return { status: 200, body: { funds: [] } };
  }

  if (path === "/api/admin/workers/legal-entities") {
    return {
      status: 200,
      body: {
        legalEntities: [
          { id: "00000000-0000-4000-8000-0000000000e1", name: "Give Hope" },
        ],
      },
    };
  }

  if (path === "/api/admin/workers") {
    return { status: 200, body: { workers: page.workers } };
  }

  return { status: 200, body: { worker: page.workers[0] } };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  page.capabilities = ["safety.restrict_publication"];
  page.search = "";
  page.workers = [worker()];
  page.warnings = [];
  page.warningsStatus = 200;
  reads = [];
  posts = [];
  postReplies = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user: null });
    }

    if (url.endsWith("/restrict/preview") || url.endsWith("/withdrawn-pages")) {
      return Response.json({ count: 0, pages: [] });
    }

    if (init?.method === "POST") {
      posts.push({
        path: url,
        body: JSON.parse(z.string().parse(init.body)),
      });

      const reply = postReplies.shift() ?? {
        status: 200,
        body: { worker: page.workers[0] },
      };

      return Response.json(reply.body, { status: reply.status });
    }

    reads.push(url);
    const reply = answer(url);

    return Response.json(reply.body, { status: reply.status });
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

function show(content: ReactNode) {
  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{
          role: "staff",
          user: null,
          tenant: null,
          capabilities: page.capabilities,
        }}
      >
        <PathParamsContext value={{ assignmentId: KESTREL }}>
          <SearchParamsContext value={new URLSearchParams(page.search)}>
            {content}
          </SearchParamsContext>
        </PathParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );
}

async function openDialog(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));

  return within(await screen.findByRole("dialog"));
}

type Dialog = Awaited<ReturnType<typeof openDialog>>;

const pick = (dialog: Dialog, name: string) =>
  fireEvent.click(dialog.getByRole("radio", { name }));

const type = (dialog: Dialog, label: string, value: string) =>
  fireEvent.change(dialog.getByLabelText(label), { target: { value } });

const submit = (dialog: Dialog, name: string) =>
  fireEvent.click(dialog.getByRole("button", { name }));

const pseudonymBox = (dialog: Dialog) =>
  dialog.queryByRole("checkbox", { name: PSEUDONYM });

function isChecked(element: HTMLElement | null) {
  assert(element);

  return element.getAttribute("aria-checked");
}

const restrict = () => openDialog("Restrict Worker Kestrel");

describe("AL-2671: a rise to a restricted level names its public alias", () => {
  it.each(["Restricted", "High risk"])(
    "to %s with a stored alias: nothing is selected at first, a submit says a choice is missing, focuses it and sends nothing",
    async (level) => {
      show(<WorkerRecord />);
      const dialog = await restrict();
      pick(dialog, level);
      type(dialog, "Reason", "Field security");

      for (const name of [
        "Keep The Radio Worker",
        "Use a different public alias",
      ]) {
        expect(isChecked(dialog.getByRole("radio", { name }))).toBe("false");
      }

      expect(dialog.queryByText(/Leave empty to keep/)).toBeNull();
      expect(
        dialog.getByText("Donors see this worker as The Radio Worker today."),
      ).toBeTruthy();
      submit(dialog, "Restrict");
      await expect(
        dialog.findByText(
          "Choose whether to keep this public alias or use a different one.",
        ),
      ).resolves.toBeTruthy();
      expect(document.activeElement).toBe(
        dialog.getByRole("radio", { name: "Keep The Radio Worker" }),
      );
      expect(posts).toEqual([]);
    },
  );

  it("keeping the stored alias sends it as text, and choosing a different one requires and sends the typed one", async () => {
    show(<WorkerRecord />);
    let dialog = await restrict();
    pick(dialog, "Restricted");
    pick(dialog, "Keep The Radio Worker");
    type(dialog, "Reason", "Field security");
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      path: `/api/admin/workers/${KESTREL}/restrict`,
      body: {
        level: "restricted",
        alias: "The Radio Worker",
        reason: "Field security",
      },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    dialog = await restrict();
    pick(dialog, "Restricted");
    pick(dialog, "Use a different public alias");
    type(dialog, "Reason", "Field security");
    submit(dialog, "Restrict");
    await expect(dialog.findByText(ALIAS_NEEDED)).resolves.toBeTruthy();
    expect(posts).toHaveLength(1);
    type(dialog, "Different public alias", "Partners in the north");
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).toEqual({
      level: "restricted",
      alias: "Partners in the north",
      reason: "Field security",
    });
  });

  it("an alias typed before the level is raised stays, as the different alias", async () => {
    show(<WorkerRecord />);
    const dialog = await restrict();
    type(dialog, "Public alias", "Partners in the north");
    pick(dialog, "Restricted");
    expect(
      isChecked(
        dialog.getByRole("radio", { name: "Use a different public alias" }),
      ),
    ).toBe("true");
    type(dialog, "Reason", "Field security");
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toMatchObject({ alias: "Partners in the north" });
  });

  it("without a stored alias the rise says donors see the worker's own name; without a rise the stored alias is still kept by an empty field; a worker who is not published has no donor sentence", async () => {
    page.workers = [worker({ publicAlias: null })];
    const first = show(<WorkerRecord />);
    let dialog = await restrict();
    pick(dialog, "Restricted");
    expect(
      dialog.getByText(
        "Donors see this worker's own name today, because no public alias is stored.",
      ),
    ).toBeTruthy();
    expect(dialog.queryByRole("radio", { name: /^Keep / })).toBeNull();
    first.unmount();
    client.clear();

    page.workers = [worker({ securityLevel: "restricted" })];
    const second = show(<WorkerRecord />);
    dialog = await restrict();
    expect(
      dialog.getByText("Leave empty to keep The Radio Worker."),
    ).toBeTruthy();
    expect(dialog.queryByRole("radio", { name: /^Keep / })).toBeNull();
    expect(dialog.queryByText(/^Donors see/)).toBeNull();
    second.unmount();
    client.clear();

    page.workers = [worker({ doNotPublish: true })];
    show(<WorkerRecord />);
    dialog = await restrict();
    pick(dialog, "Restricted");
    expect(
      dialog.getByRole("radio", { name: "Keep The Radio Worker" }),
    ).toBeTruthy();
    expect(dialog.queryByText(/^Donors see/)).toBeNull();
  });

  it("the pseudonym box appears only after the known-name refusal, unticked, and a confirmed second submit sends it for that alias", async () => {
    postReplies = [refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN)];
    show(<WorkerRecord />);
    const dialog = await restrict();
    pick(dialog, "Restricted");
    pick(dialog, "Keep The Radio Worker");
    type(dialog, "Reason", "Field security");
    expect(pseudonymBox(dialog)).toBeNull();
    submit(dialog, "Restrict");
    await expect(dialog.findByText(ALREADY_KNOWN)).resolves.toBeTruthy();
    expect(isChecked(pseudonymBox(dialog))).toBe("false");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        dialog.getByRole("radio", { name: "Keep The Radio Worker" }),
      ),
    );
    expect(posts[0]?.body).not.toHaveProperty("aliasIsPseudonym");

    fireEvent.click(dialog.getByRole("checkbox", { name: PSEUDONYM }));
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).toEqual({
      level: "restricted",
      alias: "The Radio Worker",
      aliasIsPseudonym: true,
      reason: "Field security",
    });
  });

  it("a ticked box does not carry to another alias or another level", async () => {
    postReplies = [
      refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN),
      refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN),
    ];
    show(<WorkerRecord />);
    const dialog = await restrict();
    pick(dialog, "Restricted");
    pick(dialog, "Keep The Radio Worker");
    type(dialog, "Reason", "Field security");
    submit(dialog, "Restrict");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));

    pick(dialog, "High risk");
    expect(pseudonymBox(dialog)).toBeNull();
    expect(dialog.queryByText(ALREADY_KNOWN)).toBeNull();
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).not.toHaveProperty("aliasIsPseudonym");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));

    pick(dialog, "Use a different public alias");
    type(dialog, "Different public alias", "Partners in the north");
    expect(pseudonymBox(dialog)).toBeNull();
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[2]?.body).toEqual({
      level: "high_risk",
      alias: "Partners in the north",
      reason: "Field security",
    });
  });

  it("a refusal about something else keeps the box and its tick for the next try", async () => {
    postReplies = [
      refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN),
      { status: 503, body: { error: "Busy.", code: "RETRY" } },
    ];
    show(<WorkerRecord />);
    const dialog = await restrict();
    pick(dialog, "Restricted");
    pick(dialog, "Keep The Radio Worker");
    type(dialog, "Reason", "Field security");
    submit(dialog, "Restrict");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));
    submit(dialog, "Restrict");
    await expect(dialog.findByText("Busy.")).resolves.toBeTruthy();
    expect(isChecked(pseudonymBox(dialog))).toBe("true");
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[2]?.body).toMatchObject({ aliasIsPseudonym: true });
  });

  it("a refused confirmation asks for a different alias without saying why, and takes the box away", async () => {
    postReplies = [
      refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN),
      refused("PSEUDONYM_NOT_CONFIRMABLE", NOT_CONFIRMABLE),
    ];
    show(<WorkerRecord />);
    const dialog = await restrict();
    pick(dialog, "Restricted");
    pick(dialog, "Keep The Radio Worker");
    type(dialog, "Reason", "Field security");
    submit(dialog, "Restrict");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));
    submit(dialog, "Restrict");
    await expect(dialog.findByText(NOT_CONFIRMABLE)).resolves.toBeTruthy();
    expect(pseudonymBox(dialog)).toBeNull();
    expect(dialog.queryByText(/legal name/i)).toBeNull();
  });

  it("a restricted worker's alias can be entered again to confirm it, with no change of level", async () => {
    page.workers = [worker({ securityLevel: "restricted" })];
    postReplies = [refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN)];
    show(<WorkerRecord />);
    const dialog = await restrict();
    type(dialog, "Public alias", "The Radio Worker");
    type(dialog, "Reason", "Reviewed");
    submit(dialog, "Restrict");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));
    submit(dialog, "Restrict");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).toEqual({
      alias: "The Radio Worker",
      aliasIsPseudonym: true,
      reason: "Reviewed",
    });
  });
});

describe("AL-2671: Add worker answers the same two alias refusals", () => {
  async function fill() {
    const dialog = await openDialog("Add worker");
    type(dialog, "Display name", "Worker Kestrel");
    type(dialog, "Legal name", "Someone Else");
    pick(dialog, "Restricted");
    type(dialog, "Public alias", "Worker Kestrel");
    type(dialog, "Reason", "New field worker");
    await dialog.findByText("Give Hope");

    return dialog;
  }

  it("shows the known-name refusal on the alias field, offers the box unticked, and sends the confirmation once ticked", async () => {
    postReplies = [refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN)];
    show(<WorkersDirectory />);
    const dialog = await fill();
    expect(pseudonymBox(dialog)).toBeNull();
    submit(dialog, "Add worker");
    await expect(dialog.findByText(ALREADY_KNOWN)).resolves.toBeTruthy();
    expect(isChecked(pseudonymBox(dialog))).toBe("false");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        dialog.getByLabelText("Public alias"),
      ),
    );
    expect(posts[0]?.body).not.toHaveProperty("aliasIsPseudonym");
    fireEvent.click(dialog.getByRole("checkbox", { name: PSEUDONYM }));
    submit(dialog, "Add worker");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).toMatchObject({
      alias: "Worker Kestrel",
      aliasIsPseudonym: true,
    });
  });

  it.each([
    ["Public alias", "Partners in the north"],
    ["Display name", "Worker Merlin"],
    ["Legal name", "Another Person"],
  ])("a new %s takes the box and its tick away", async (label, value) => {
    postReplies = [refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN)];
    show(<WorkersDirectory />);
    const dialog = await fill();
    submit(dialog, "Add worker");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));
    type(dialog, label, value);
    expect(pseudonymBox(dialog)).toBeNull();
    expect(dialog.queryByText(ALREADY_KNOWN)).toBeNull();
    submit(dialog, "Add worker");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).not.toHaveProperty("aliasIsPseudonym");
  });

  it("a refused confirmation asks for a different alias and takes the box away", async () => {
    postReplies = [
      refused("ALIAS_ALREADY_KNOWN", ALREADY_KNOWN),
      refused("PSEUDONYM_NOT_CONFIRMABLE", NOT_CONFIRMABLE),
    ];
    show(<WorkersDirectory />);
    const dialog = await fill();
    submit(dialog, "Add worker");
    fireEvent.click(await dialog.findByRole("checkbox", { name: PSEUDONYM }));
    submit(dialog, "Add worker");
    await expect(dialog.findByText(NOT_CONFIRMABLE)).resolves.toBeTruthy();
    expect(pseudonymBox(dialog)).toBeNull();
  });
});

describe("AL-2671: staff see which workers need a different public alias", () => {
  const heron = worker({
    assignmentId: HERON,
    displayName: "Worker Heron",
    publicAlias: "Worker Heron",
    securityLevel: "restricted",
  });

  it("the directory counts them and filters to them, and a record opened from the filter returns to it", async () => {
    page.workers = [worker(), heron];
    page.warnings = [{ assignmentId: HERON, sources: ["display_name"] }];
    const all = show(<WorkersDirectory />);
    await expect(
      screen.findByText("1 public alias to change"),
    ).resolves.toBeTruthy();
    const link = screen.getByRole("link", { name: "Show this worker" });
    expect(link.getAttribute("href")).toContain("/workers?review=alias");
    all.unmount();

    page.search = "review=alias";
    const filtered = show(<WorkersDirectory />);
    const row = await screen.findByRole("link", { name: "Worker Heron" });
    expect(row.getAttribute("href")).toContain(
      `/workers/${HERON}?review=alias`,
    );
    expect(screen.queryByRole("link", { name: "Worker Kestrel" })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Alias to change" })
        .getAttribute("aria-current"),
    ).toBe("page");
    filtered.unmount();

    page.workers = [worker()];
    show(<WorkerRecord />);

    const back = await screen.findByRole("link", {
      name: "Workers who need a different alias",
    });

    expect(back.getAttribute("href")).toContain("/workers?review=alias");
  });

  it("counts several, and says when none is left", async () => {
    page.workers = [worker({ securityLevel: "restricted" }), heron];
    page.warnings = [
      { assignmentId: KESTREL, sources: ["fund"] },
      { assignmentId: HERON, sources: ["display_name"] },
    ];
    const two = show(<WorkersDirectory />);
    await expect(
      screen.findByText("2 public aliases to change"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Show these workers" }),
    ).toBeTruthy();
    two.unmount();
    client.clear();

    page.warnings = [];
    page.search = "review=alias";
    show(<WorkersDirectory />);
    await expect(
      screen.findByText("No worker needs a different public alias."),
    ).resolves.toBeTruthy();
  });

  it("the record says so beside Restrict, names what the alias repeats, and offers the pseudonym path only when no legal name is among it", async () => {
    page.workers = [
      worker({
        securityLevel: "restricted",
        publicAlias: "Worker Kestrel",
      }),
    ];
    page.warnings = [
      { assignmentId: HERON, sources: ["legal_name"] },
      { assignmentId: KESTREL, sources: ["display_name", "fund"] },
    ];
    const first = show(<WorkerRecord />);
    await expect(
      screen.findByText("Public alias to change"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByText(
        "The public alias repeats the display name and a fund's name, so people may know it.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/enter the same alias/)).toBeTruthy();
    first.unmount();
    client.clear();

    page.warnings = [{ assignmentId: KESTREL, sources: ["legal_name"] }];
    show(<WorkerRecord />);
    await expect(
      screen.findByText(
        "The public alias repeats the legal name, so people may know it.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/enter the same alias/)).toBeNull();
  });

  it("says nothing for a worker with no warning, and nothing is asked or shown without the safety capability", async () => {
    page.warnings = [{ assignmentId: HERON, sources: ["display_name"] }];
    const first = show(<WorkerRecord />);
    await waitFor(() =>
      expect(reads).toContain("/api/admin/workers/alias-warnings"),
    );
    await screen.findByRole("button", { name: "Restrict Worker Kestrel" });
    expect(screen.queryByText(/public alias(es)? to change/i)).toBeNull();
    first.unmount();
    client.clear();

    reads = [];
    page.capabilities = [];
    page.search = "review=alias";
    page.workers = [worker(), heron];
    const directory = show(<WorkersDirectory />);
    await screen.findByRole("link", { name: "Worker Kestrel" });
    expect(screen.getByRole("link", { name: "Worker Heron" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Alias to change" })).toBeNull();
    directory.unmount();
    client.clear();

    page.warnings = [{ assignmentId: KESTREL, sources: ["display_name"] }];
    show(<WorkerRecord />);
    await screen.findByText(/Only staff with the Restrict publication/);
    expect(screen.queryByText(/public alias(es)? to change/i)).toBeNull();
    expect(reads).not.toContain("/api/admin/workers/alias-warnings");
  });

  it("a failed check says so with Try again, on the directory, its filter and the record, never as no warning", async () => {
    page.warningsStatus = 500;
    const directory = show(<WorkersDirectory />);
    await expect(
      screen.findByText("Public aliases could not be checked."),
    ).resolves.toBeTruthy();
    directory.unmount();
    client.clear();

    page.search = "review=alias";
    const filtered = show(<WorkersDirectory />);
    await screen.findByText("Public aliases could not be checked.");
    expect(
      screen.queryByText("No worker needs a different public alias."),
    ).toBeNull();
    page.warningsStatus = 200;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(
      screen.findByText("No worker needs a different public alias."),
    ).resolves.toBeTruthy();
    filtered.unmount();
    client.clear();

    page.warningsStatus = 500;
    show(<WorkerRecord />);
    await expect(
      screen.findByText("Public aliases could not be checked."),
    ).resolves.toBeTruthy();
  });
});

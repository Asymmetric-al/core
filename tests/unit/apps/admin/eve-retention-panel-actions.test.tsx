// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { EveRetentionPanel } from "../../../../apps/admin/app/(app)/settings/eve/retention-panel";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

beforeEach(() => getQueryClient().clear());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

test("preserves the expiry action and blocks duplicate activation while pending", async () => {
  let completeExpiry: ((response: Response) => void) | undefined;

  const pendingExpiry = new Promise<Response>((resolve) => {
    completeExpiry = resolve;
  });

  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    expect(input).toBe("/api/admin/eve/retention");

    if (init?.method === "POST") {
      return pendingExpiry;
    }

    return Promise.resolve(
      Response.json(
        {
          categories: [],
          artifacts: [],
          holds: [],
          lifecycle: [],
          requestId: "fixture-request",
        },
        { status: 200 },
      ),
    );
  });

  vi.stubGlobal("fetch", fetchMock);
  const queryClient = getQueryClient();

  try {
    const view = render(
      <QueryProvider>
        <EveRetentionPanel />
      </QueryProvider>,
    );

    await waitFor(() =>
      expect(view.getByText("No replay artifacts.")).toBeTruthy(),
    );
    const button = view.getByRole("button", { name: "Run expiry" });

    fireEvent.click(button);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
      expect(button.getAttribute("aria-disabled")).toBe("true");
    });
    fireEvent.click(button);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);

    const [, request] =
      fetchMock.mock.calls.find(([, init]) => init?.method === "POST") ?? [];

    expect(request?.credentials).toBe("same-origin");
    expect(JSON.parse(z.string().parse(request?.body))).toEqual({
      action: "run_expiry",
      limit: 100,
    });

    await act(async () => {
      completeExpiry?.(Response.json({ ok: true }, { status: 200 }));
      await pendingExpiry;
    });
    await waitFor(() =>
      expect(button.getAttribute("aria-disabled")).not.toBe("true"),
    );
  } finally {
    queryClient.clear();
  }
});

test("keeps the existing permission-error response visible without inventing success", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe("/api/admin/eve/retention");

      const payload =
        init?.method === "POST"
          ? { error: "Forbidden" }
          : {
              categories: [],
              artifacts: [],
              holds: [],
              lifecycle: [],
              requestId: "fixture-request",
            };

      return Promise.resolve(
        Response.json(payload, {
          status: init?.method === "POST" ? 403 : 200,
        }),
      );
    }),
  );
  const queryClient = getQueryClient();

  try {
    const view = render(
      <QueryProvider>
        <EveRetentionPanel />
      </QueryProvider>,
    );

    await waitFor(() =>
      expect(view.getByText("No replay artifacts.")).toBeTruthy(),
    );
    fireEvent.click(view.getByRole("button", { name: "Run expiry" }));
    await waitFor(() => expect(view.getByText("Forbidden")).toBeTruthy());
  } finally {
    queryClient.clear();
  }
});

const ARTIFACT_ID = "00000000-0000-4000-8000-0000000000a1";
const EXPIRED_ARTIFACT_ID = "00000000-0000-4000-8000-0000000000a2";

function retentionView(expiresAt = "2099-06-01T00:00:00.000Z") {
  return {
    categories: [
      {
        category: "replay",
        retentionDays: 180,
        metadataOnly: false,
        description: "Redacted replay artifacts.",
      },
      {
        category: "launch_manifest",
        retentionDays: 365,
        metadataOnly: true,
        description: "Launch evidence.",
      },
    ],
    artifacts: [
      {
        id: ARTIFACT_ID,
        category: "replay",
        artifactKind: "replay",
        redactedSummary: "Replay of the failed run.",
        status: "available",
        expiresAt,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: EXPIRED_ARTIFACT_ID,
        category: "replay",
        artifactKind: "debug",
        redactedSummary: "Debug output already expired.",
        status: "expired",
        expiresAt: "2026-06-01T00:00:00.000Z",
        createdAt: "2025-12-01T00:00:00.000Z",
      },
    ],
    holds: [],
    lifecycle: [],
    requestId: "fixture-request",
  };
}

const postedBody = z.record(z.string(), z.json());

function requestBody(body: BodyInit | null | undefined) {
  return postedBody.parse(JSON.parse(z.string().parse(body)));
}

function stubRetention(
  post: (body: z.output<typeof postedBody>) => Response,
  expiresAt?: string,
) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    expect(input).toBe("/api/admin/eve/retention");

    if (init?.method === "POST") {
      return Promise.resolve(post(requestBody(init.body)));
    }

    return Promise.resolve(
      Response.json(retentionView(expiresAt), { status: 200 }),
    );
  });

  vi.stubGlobal("fetch", fetchMock);

  return {
    posts: () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === "POST")
        .map(([, init]) => requestBody(init?.body)),
    reads: () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST").length,
  };
}

function renderPanel() {
  return render(
    <QueryProvider>
      <EveRetentionPanel />
    </QueryProvider>,
  );
}

function choose(
  view: ReturnType<typeof renderPanel>,
  box: string,
  option: string,
) {
  fireEvent.click(view.getByRole("combobox", { name: box }));
  fireEvent.pointerDown(view.getByRole("option", { name: option }), {
    pointerType: "mouse",
  });
  fireEvent.click(view.getByRole("option", { name: option }));
}

test("places a human hold with its type, scope, target and reason (ISM-46)", async () => {
  const stub = stubRetention(() =>
    Response.json(
      {
        result: { holdId: "00000000-0000-4000-8000-0000000000b1" },
        requestId: "fixture-request",
      },
      { status: 200 },
    ),
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  choose(view, "Hold type", "Legal");
  choose(view, "Category", "Launch manifest");
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Counsel asked us to keep launch evidence." },
  });
  fireEvent.click(view.getByRole("button", { name: "Place hold" }));

  await waitFor(() =>
    expect(stub.posts()).toEqual([
      {
        action: "set_hold",
        holdType: "legal",
        scopeType: "category",
        targetId: "launch_manifest",
        reason: "Counsel asked us to keep launch evidence.",
      },
    ]),
  );
  await waitFor(() => expect(stub.reads()).toBe(2));
  await waitFor(() => expect(view.getByText("Hold placed.")).toBeTruthy());
  expect(view.getByLabelText("Reason")).toHaveProperty("value", "");
});

test("a refused hold says why and keeps what the operator chose and typed", async () => {
  const refusal = "An active hold already covers that target.";

  const stub = stubRetention(() =>
    Response.json({ error: refusal }, { status: 409 }),
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  choose(view, "Hold type", "Legal");
  choose(view, "Category", "Launch manifest");
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Counsel asked us to keep launch evidence." },
  });

  const place = view.getByRole("button", { name: "Place hold" });
  place.focus();
  fireEvent.click(place);

  const alert = await view.findByRole("alert");

  expect(alert.textContent).toContain(refusal);
  expect(stub.posts()).toHaveLength(1);
  expect(view.getByLabelText("Reason")).toHaveProperty(
    "value",
    "Counsel asked us to keep launch evidence.",
  );
  expect(
    view.getByRole("combobox", { name: "Hold type" }).textContent,
  ).toContain("Legal");
  expect(
    view.getByRole("combobox", { name: "Category" }).textContent,
  ).toContain("Launch manifest");
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Place hold" }),
  );
  expect(view.queryByText("Hold placed.")).toBeNull();
});

test("holds a listed artifact by its own ID", async () => {
  const stub = stubRetention(() =>
    Response.json(
      {
        result: { holdId: "00000000-0000-4000-8000-0000000000b2" },
        requestId: "fixture-request",
      },
      { status: 200 },
    ),
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  choose(view, "Hold scope", "Artifact");
  choose(view, "Artifact", "Replay: Replay of the failed run.");
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Incident 42 needs this replay." },
  });
  fireEvent.click(view.getByRole("button", { name: "Place hold" }));

  await waitFor(() =>
    expect(stub.posts()).toEqual([
      {
        action: "set_hold",
        holdType: "incident",
        scopeType: "artifact",
        targetId: ARTIFACT_ID,
        reason: "Incident 42 needs this replay.",
      },
    ]),
  );
});

test("does not place a hold without a target and a reason, and never picks the target itself", async () => {
  const stub = stubRetention(() => Response.json({}, { status: 500 }));
  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  fireEvent.click(view.getByRole("button", { name: "Place hold" }));

  await waitFor(() =>
    expect(view.getByText("Choose the category to hold.")).toBeTruthy(),
  );
  expect(view.getByText("Enter why this hold is needed.")).toBeTruthy();
  expect(document.activeElement).toBe(
    view.getByRole("combobox", { name: "Category" }),
  );

  choose(view, "Category", "Replay");
  fireEvent.click(view.getByRole("button", { name: "Place hold" }));

  expect(view.queryByText("Choose the category to hold.")).toBeNull();
  expect(stub.posts()).toEqual([]);
  expect(document.activeElement).toBe(view.getByLabelText("Reason"));
});

test("downloads an available artifact through a short-lived signed link (ISM-46)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });

  const signed = "https://storage.example.test/signed/replay?token=t";

  const stub = stubRetention(() =>
    Response.json(
      {
        result: { downloadUrl: signed, expiresInSeconds: 60 },
        requestId: "fixture-request",
      },
      { status: 200 },
    ),
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  expect(
    view.queryByRole("button", {
      name: "Get download link: Debug: Debug output already expired.",
    }),
  ).toBeNull();
  fireEvent.click(
    view.getByRole("button", {
      name: "Get download link: Replay: Replay of the failed run.",
    }),
  );

  const link = await view.findByRole("link", {
    name: "Download replay (link expires in 60 seconds)",
  });

  expect(stub.posts()).toEqual([
    { action: "download_artifact", artifactId: ARTIFACT_ID },
  ]);
  expect(link.getAttribute("href")).toBe(signed);
  expect(link.getAttribute("rel")).toContain("noreferrer");
  expect(
    view.getByText("Download link ready. It works for 60 seconds."),
  ).toBeTruthy();

  link.focus();
  act(() => {
    vi.advanceTimersByTime(59_000);
  });
  expect(view.queryByRole("link")).toBe(link);

  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(view.queryByRole("link")).toBeNull();
  expect(document.activeElement).toBe(
    view.getByRole("button", {
      name: "Get download link: Replay: Replay of the failed run.",
    }),
  );
});

test("a refused download says why beside its artifact", async () => {
  stubRetention(() =>
    Response.json({ error: "Replay artifact was not found." }, { status: 404 }),
  );

  const view = renderPanel();

  fireEvent.click(
    await view.findByRole("button", {
      name: "Get download link: Replay: Replay of the failed run.",
    }),
  );

  const alert = await view.findByRole("alert");

  expect(alert.textContent).toBe("Replay artifact was not found.");
  expect(view.queryByRole("link")).toBeNull();
});

function artifactRow(view: ReturnType<typeof renderPanel>) {
  const row = view.getByText("Replay of the failed run.").closest("li");

  if (!row) {
    throw new Error("Missing artifact row");
  }

  return within(row);
}

test("an available artifact past its expiry reads Expired with no download, and can still be held (ISM-22)", async () => {
  const stub = stubRetention(
    () =>
      Response.json(
        {
          result: { holdId: "00000000-0000-4000-8000-0000000000b3" },
          requestId: "fixture-request",
        },
        { status: 200 },
      ),
    "2026-01-01T00:00:00.000Z",
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  const row = artifactRow(view);

  expect(row.getByText("Expired")).toBeTruthy();
  expect(row.queryByText("Available")).toBeNull();
  expect(row.queryByRole("button")).toBeNull();

  choose(view, "Hold scope", "Artifact");
  choose(view, "Artifact", "Replay: Replay of the failed run.");
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Keep it before the next expiry run." },
  });
  fireEvent.click(view.getByRole("button", { name: "Place hold" }));

  await waitFor(() =>
    expect(stub.posts()).toEqual([
      {
        action: "set_hold",
        holdType: "incident",
        scopeType: "artifact",
        targetId: ARTIFACT_ID,
        reason: "Keep it before the next expiry run.",
      },
    ]),
  );
});

test("an artifact whose expiry passes while the page is open turns Expired and loses its download", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  stubRetention(
    () => Response.json({}, { status: 500 }),
    new Date(Date.now() + 120_000).toISOString(),
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  const row = artifactRow(view);

  expect(row.getByText("Available")).toBeTruthy();
  expect(row.getByRole("button")).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(121_000);
  });

  expect(row.getByText("Expired")).toBeTruthy();
  expect(row.queryByRole("button")).toBeNull();
});

test("an expiry further off than one browser timer can wait still turns the artifact Expired on time", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });

  const day = 86_400_000;

  stubRetention(
    () => Response.json({}, { status: 500 }),
    new Date(Date.now() + 40 * day).toISOString(),
  );

  const view = renderPanel();

  await waitFor(() =>
    expect(view.getByText("Replay of the failed run.")).toBeTruthy(),
  );
  const row = artifactRow(view);

  act(() => {
    vi.advanceTimersByTime(25 * day);
  });
  expect(row.getByText("Available")).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(16 * day);
  });
  expect(row.getByText("Expired")).toBeTruthy();
});

test("requesting a second artifact download does not show the first link on the second row while pending", async () => {
  const secondId = "00000000-0000-4000-8000-0000000000a3";
  const firstUrl = "https://storage.example.test/signed/first-replay";
  const secondUrl = "https://storage.example.test/signed/second-replay";

  let finishSecond: ((response: Response) => void) | undefined;

  const pendingSecond = new Promise<Response>((resolve) => {
    finishSecond = resolve;
  });

  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe("/api/admin/eve/retention");

      if (init?.method === "POST") {
        const body = requestBody(init.body);

        if (body.artifactId === ARTIFACT_ID) {
          return Promise.resolve(
            Response.json(
              {
                result: { downloadUrl: firstUrl, expiresInSeconds: 60 },
                requestId: "fixture-request",
              },
              { status: 200 },
            ),
          );
        }

        return pendingSecond;
      }

      const base = retentionView();

      return Promise.resolve(
        Response.json(
          {
            ...base,
            artifacts: [
              ...base.artifacts,
              {
                id: secondId,
                category: "replay",
                artifactKind: "replay",
                redactedSummary: "Second replay artifact.",
                status: "available",
                expiresAt: "2099-06-01T00:00:00.000Z",
                createdAt: "2026-12-02T00:00:00.000Z",
              },
            ],
          },
          { status: 200 },
        ),
      );
    }),
  );

  const view = renderPanel();

  fireEvent.click(
    await view.findByRole("button", {
      name: "Get download link: Replay: Replay of the failed run.",
    }),
  );

  const firstLink = await view.findByRole("link", {
    name: "Download replay (link expires in 60 seconds)",
  });

  expect(firstLink.getAttribute("href")).toBe(firstUrl);

  fireEvent.click(
    view.getByRole("button", {
      name: "Get download link: Replay: Second replay artifact.",
    }),
  );

  await waitFor(() => expect(view.queryByRole("link")).toBeNull());
  expect(
    view.queryByText("Download link ready. It works for 60 seconds."),
  ).toBeNull();

  await act(async () => {
    finishSecond?.(
      Response.json(
        {
          result: { downloadUrl: secondUrl, expiresInSeconds: 60 },
          requestId: "fixture-request",
        },
        { status: 200 },
      ),
    );
    await pendingSecond;
  });

  const secondLink = await view.findByRole("link", {
    name: "Download replay (link expires in 60 seconds)",
  });

  expect(secondLink.getAttribute("href")).toBe(secondUrl);
});

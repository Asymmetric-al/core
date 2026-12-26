// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentReference } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/document-reference";

const GRACE = "5b0c2a52-8f1e-4d0f-9a51-6f3e2b1c0a01";
const WELL = "7cc4f106-4c3d-4164-857b-d329a276d542";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DocumentReference", () => {
  it("asks for only the project's fund and keeps its full ID on the copy button", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ funds: [{ id: WELL, name: "  Village well  " }] }),
    );

    vi.stubGlobal("fetch", fetchMock);
    render(<DocumentReference data={{ id: 1, fundId: WELL }} />);

    await expect(screen.findByText("Village well")).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", { name: `Copy Fund ID ${WELL}` }),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `/api/admin/funds?id=${WELL}`,
      expect.objectContaining({
        credentials: "include",
        cache: "no-store",
      }),
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts a replaced lookup, ignores its late answer and clears the last name as the fund changes", async () => {
    const first = Promise.withResolvers<Response>();
    const second = Promise.withResolvers<Response>();
    const third = Promise.withResolvers<Response>();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);

    vi.stubGlobal("fetch", fetchMock);
    const view = render(<DocumentReference data={{ id: 1, fundId: WELL }} />);
    expect(screen.getByText("7cc4f106…d542")).toBeTruthy();
    const original = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(original?.aborted).toBe(false);

    view.rerender(<DocumentReference data={{ id: 2, fundId: GRACE }} />);
    expect(original?.aborted).toBe(true);
    expect(screen.getByText("5b0c2a52…0a01")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `Copy Fund ID ${GRACE}` }),
    ).toBeTruthy();

    await act(async () =>
      second.resolve(
        Response.json({ funds: [{ id: GRACE, name: "Training" }] }),
      ),
    );
    expect(screen.getByText("Training")).toBeTruthy();
    await act(async () =>
      first.resolve(Response.json({ funds: [{ id: WELL, name: "Old well" }] })),
    );
    expect(screen.getByText("Training")).toBeTruthy();
    expect(screen.queryByText("Old well")).toBeNull();

    view.rerender(<DocumentReference data={{ id: 2, fundId: WELL }} />);
    expect(screen.queryByText("Training")).toBeNull();
    expect(screen.getByText("7cc4f106…d542")).toBeTruthy();
    const last = fetchMock.mock.calls[2]?.[1]?.signal;
    expect(last?.aborted).toBe(false);
    view.unmount();
    expect(last?.aborted).toBe(true);
    await act(async () => third.reject(new TypeError("Connection dropped")));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/api/admin/funds?id=${WELL}`,
      `/api/admin/funds?id=${GRACE}`,
      `/api/admin/funds?id=${WELL}`,
    ]);
  });

  it.each([
    ["a missing fund", async () => Response.json({ funds: [] })],
    [
      "another fund",
      async () => Response.json({ funds: [{ id: GRACE, name: "Other" }] }),
    ],
    [
      "a blank name",
      async () => Response.json({ funds: [{ id: WELL, name: "  " }] }),
    ],
    [
      "malformed data",
      async () => Response.json({ funds: [{ id: WELL, name: 17 }] }),
    ],
    [
      "a dropped connection",
      async () => {
        throw new TypeError("Connection dropped");
      },
    ],
  ] as const)(
    "keeps the ID after %s without retrying the directory",
    async (_reason, reply) => {
      const fetchMock = vi.fn<typeof fetch>(reply);
      vi.stubGlobal("fetch", fetchMock);
      await act(async () => {
        render(<DocumentReference data={{ id: 1, fundId: WELL }} />);
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(screen.getByText("7cc4f106…d542")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: `Copy Fund ID ${WELL}` }),
      ).toBeTruthy();
    },
  );

  it("keeps a malformed stored ID copyable without making a directory request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const fundId = "not-a-uuid&offset=200";
    render(<DocumentReference data={{ id: 1, fundId }} />);

    expect(screen.getByText("not-a-uu…=200")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `Copy Fund ID ${fundId}` }),
    ).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the missionary a giving page is for, with the ID one copy away", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          missionaries: [{ id: GRACE, profile: { full_name: "Grace Okafor" } }],
        }),
      ),
    );
    render(<DocumentReference data={{ id: 1, missionaryId: GRACE }} />);

    await waitFor(() => expect(screen.getByText("Grace Okafor")).toBeTruthy());
    expect(screen.getByText(/^for/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `Copy Missionary ID ${GRACE}` }),
    ).toBeTruthy();
  });

  it("keeps the short ID when the name cannot load", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response("forbidden", { status: 403 }),
    );

    vi.stubGlobal("fetch", fetchMock);
    render(<DocumentReference data={{ id: 1, fundId: GRACE }} />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/admin\/funds/),
        expect.any(Object),
      ),
    );
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/^\/api\/admin\/funds/);
    expect(screen.getByText("5b0c2a52…0a01")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `Copy Fund ID ${GRACE}` }),
    ).toBeTruthy();
  });

  it("renders nothing for a document without a reference", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <DocumentReference data={{ id: 1, title: "About us" }} />,
    );

    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

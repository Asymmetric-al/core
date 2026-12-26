// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
  ADMIN_CRM_RECORDS_QUERY_KEY,
  useCreateLinkedCrmNote,
} from "../../../../packages/database/hooks/admin-crm-detail";
import { isCrmNoteOutcomeUnknown } from "../../../../packages/database/hooks/crm-note-submission";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

describe("library mutation pending ownership", () => {
  it("exposes pending until the note request settles and invalidates the app's caches", async () => {
    const response = Promise.withResolvers<Response>();
    const fetchMock = vi.fn(() => response.promise);
    vi.stubGlobal("fetch", fetchMock);
    const client = getQueryClient();

    const keys = [
      [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, "fixture-record"],
      [...ADMIN_CRM_RECORDS_QUERY_KEY, "fixture-list"],
      ["admin", "crm", "notes", "fixture-record"],
    ];

    for (const key of keys) {
      client.setQueryData(key, { fixture: true });
    }

    const { result } = renderHook(
      () => useCreateLinkedCrmNote("fixture-record"),
      { wrapper: Wrapper },
    );

    expect(result.current.isPending).toBe(false);
    act(() =>
      result.current.mutate({
        body: "Fixture note",
        title: "Fixture",
        linkedRecordId: "fixture-record",
        linkedRecordType: "donor_profile",
      }),
    );
    await waitFor(() => expect(result.current.isPending).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/crm/notes",
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );
    await act(async () => {
      response.resolve(Response.json({ note: { id: "fixture-note" } }));
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.isPending).toBe(false);

    for (const key of keys) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });
});

test("preserves the receipt of a repeated restricted note and invalidates its cached record", async () => {
  const client = getQueryClient();
  const key = [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, "r1"];
  client.setQueryData(key, { id: "r1" });

  const payload = {
    commandLogId: "log",
    duplicate: true,
    requestId: "req",
    rollback: { existingCrmPath: "/crm" },
    note: {
      id: "n",
      tenantId: "t1",
      title: "Info",
      body: "Private",
      bodyPreview: "Private",
      authorName: "Admin",
      linkedRecordId: "r1",
      linkedRecordLabel: null,
      linkedRecordType: "donor_profile",
      visibility: "restricted",
      source: "local",
      createdAt: "then",
      updatedAt: "now",
      extra: 1,
    },
  };

  vi.stubGlobal("fetch", async () => Response.json(payload));

  const { result } = renderHook(() => useCreateLinkedCrmNote("r1"), {
    wrapper: Wrapper,
  });

  const input = {
    visibility: "restricted",
    title: "Info",
    linkedRecordType: "donor_profile",
    linkedRecordId: "r1",
    body: "Private",
  } satisfies Parameters<typeof result.current.mutateAsync>[0];

  await act(async () => {
    await expect(result.current.mutateAsync(input)).resolves.toStrictEqual(
      payload,
    );
  });
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

test("keeps a failed note receipt out of the success and invalidation path", async () => {
  const client = getQueryClient();
  const key = [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, "r1"];
  client.setQueryData(key, { id: "r1" });
  vi.stubGlobal("fetch", async () => Response.json({ note: { id: 42 } }));

  const { result } = renderHook(() => useCreateLinkedCrmNote("r1"), {
    wrapper: Wrapper,
  });

  const errors: Error[] = [];

  await act(async () => {
    try {
      await result.current.mutateAsync({
        body: "Private",
        title: "Note",
        linkedRecordId: "r1",
        linkedRecordType: "donor_profile",
      });
    } catch (error) {
      if (!(error instanceof Error)) {
        throw new TypeError("Expected an Error", { cause: error });
      }

      errors.push(error);
    }
  });

  const [caught] = errors;

  if (!caught) {
    throw new TypeError("Expected note mutation to reject");
  }

  expect(isCrmNoteOutcomeUnknown(caught)).toBe(true);
  const { cause } = caught;
  expect(cause).toBeInstanceOf(Error);

  if (!(cause instanceof Error)) {
    throw new TypeError("Expected a schema Error cause");
  }

  expect(cause.message).toMatch(/id/);
  expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});

import { isValidElement, Suspense, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ headers: 0, host: 0, user: 0 }));

vi.mock("next/headers", () => ({
  headers: async () => {
    reads.headers += 1;
    return new Headers({ host: "give.example.test" });
  },
}));

vi.mock("@asym/database/supabase/server", () => ({
  createAnonymousClient: () => ({
    rpc: async () => {
      reads.host += 1;
      return { data: [], error: null };
    },
  }),
  createClient: async () => ({
    auth: {
      getUser: async () => {
        reads.user += 1;
        return { data: { user: null } };
      },
    },
  }),
}));

const { default: CheckoutPage } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/page");
const { CheckoutPageClient } =
  await import("../../../../apps/donor/app/(public)/(solid)/checkout/checkout-client");

type Element = ReactElement<{ children?: unknown; fallback?: unknown }>;

function suspenseIn(node: unknown): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = suspenseIn(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as Element;
  if (element.type === Suspense) return element;
  return suspenseIn(element.props.children);
}

const FUND = "11111111-1111-4111-8111-111111111111";

describe("AL-2681 part C item zero, item 57: the checkout page streams its request-time reads inside a boundary it owns", () => {
  it("the page awaits nothing itself: it answers at once with a Suspense boundary and a fallback, and has read neither the request nor the database", () => {
    const page: unknown = CheckoutPage({
      searchParams: Promise.resolve({ fund_id: FUND }),
    });
    expect(page).not.toBeInstanceOf(Promise);
    const boundary = suspenseIn(page);
    expect(boundary).not.toBeNull();
    expect(boundary!.props.fallback).toBeTruthy();
    expect(reads).toEqual({ headers: 0, host: 0, user: 0 });
  });

  it("inside the boundary the reads happen, and the checkout gets the link the address carried", async () => {
    const boundary = suspenseIn(
      CheckoutPage({ searchParams: Promise.resolve({ fund_id: FUND }) }),
    )!;
    const body = boundary.props.children as ReactElement<object>;
    const render = body.type as (props: object) => Promise<unknown>;
    const rendered = (await render(body.props)) as ReactElement<{
      link: { target: unknown };
    }>;
    expect(rendered.type).toBe(CheckoutPageClient);
    expect(rendered.props.link.target).toEqual({ kind: "fund", id: FUND });
    expect(
      (rendered.props as unknown as { accountLinks: boolean }).accountLinks,
    ).toBe(false);
    expect(reads.headers).toBe(1);
    expect(reads.host).toBeGreaterThan(0);
  });
});

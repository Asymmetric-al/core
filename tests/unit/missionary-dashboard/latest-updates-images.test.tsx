/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    unoptimized,
  }: {
    src: string;
    alt: string;
    unoptimized?: boolean;
  }) => (
    // eslint-disable-next-line @next/next/no-img-element -- test double that shows what next/image was asked to load
    <img src={src} alt={alt} data-unoptimized={String(Boolean(unoptimized))} />
  ),
}));

const { LatestUpdatesCard } =
  await import("../../../packages/missionary/components/home/home-cards");

type Update = Parameters<typeof LatestUpdatesCard>[0]["updates"][number];

const PHOTO = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";

function update(overrides: Partial<Update>): Update {
  return {
    id: "u1",
    title: "New classroom opens",
    excerpt: "We opened the new classroom.",
    postType: "Story",
    imageUrl: null,
    visibility: "public",
    status: "published",
    createdAt: "2026-11-01T10:00:00.000Z",
    engagementCount: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it("WP7 2a: shows an update's custody picture at the missionary app's own address, unoptimized", () => {
  const { container } = render(
    <LatestUpdatesCard
      updates={[update({ imageUrl: `/api/media/${PHOTO}` })]}
      formatDay={(value) => value}
    />,
  );
  const image = container.querySelector("img");
  expect(image?.getAttribute("src")).toBe(`/missionary/api/media/${PHOTO}`);
  expect(image?.getAttribute("data-unoptimized")).toBe("true");
});

it("WP7 2a: shows the update's opening lines, not an old web address", () => {
  const { container } = render(
    <LatestUpdatesCard
      updates={[update({ imageUrl: "https://images.unsplash.com/photo-1" })]}
      formatDay={(value) => value}
    />,
  );
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByText("We opened the new classroom.")).toBeTruthy();
});

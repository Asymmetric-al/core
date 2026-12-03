// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

// Defer the app entrypoint until the Next boundaries are mocked.
const [{ default: WorkerProfilePage }, { getFieldWorkers }] = await Promise.all(
  [
    import("../../../../apps/donor/app/(public)/(solid)/workers/[id]/page"),
    import("../../../../apps/donor/lib/mock-data"),
  ],
);

vi.mock("next/navigation", () => ({ notFound: vi.fn() }));
vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));

// Public worker profiles render static demo data, so the page must say so
// rather than present its story, verification and funding figures as live.
it("labels the public worker profile as sample content", async () => {
  const worker = getFieldWorkers()[0]!;
  const html = renderToStaticMarkup(
    await WorkerProfilePage({ params: Promise.resolve({ id: worker.id }) }),
  );
  const root = document.createElement("div");
  root.innerHTML = html;
  const note = root.querySelector('[role="note"]');
  expect(note?.textContent).toContain("Sample profile");
  expect(note?.textContent).toContain("funding progress");
  expect(note?.textContent).toContain("updates on this profile are examples");
  expect(root.textContent).not.toContain("Verified");
});

it("links to no deleted sample page, in the page or its breadcrumb", async () => {
  const worker = getFieldWorkers()[0]!;
  const html = renderToStaticMarkup(
    await WorkerProfilePage({ params: Promise.resolve({ id: worker.id }) }),
  );
  const root = document.createElement("div");
  root.innerHTML = html;
  const hrefs = Array.from(root.querySelectorAll("a[href]"), (link) =>
    link.getAttribute("href"),
  );
  expect(hrefs).not.toContain("/");
  expect(hrefs).not.toContain("/workers");
  const breadcrumb = Array.from(
    root.querySelectorAll('script[type="application/ld+json"]'),
    (script) => JSON.parse(script.textContent ?? "{}"),
  ).find((data) => data["@type"] === "BreadcrumbList");
  expect(
    breadcrumb.itemListElement.map((item: { name: string }) => item.name),
  ).toEqual([worker.title]);
});

// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { PageAddressField } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageAddressField";
import {
  DOC,
  OPENED,
  SITE,
  closeStudio,
  connectStudio,
  openStudioEditor,
  pass,
} from "./web-studio-payload-editor";

const PARENT = "22222222-2222-4222-8222-222222222222";

const parentPage = {
  id: PARENT,
  site: SITE,
  title: "Work",
  slug: "work",
  family: "standard",
  parentPage: null,
  updatedAt: OPENED,
};

afterEach(closeStudio);

async function openPage({ available }: { available: boolean }) {
  const network = connectStudio();
  const publications: (string | null)[] = [];
  const reads = { available, pageLists: 0, publications };

  window.fetch = async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );

    if (url.pathname.endsWith("/web-studio/page-publication")) {
      const ids = url.searchParams.get("ids");

      if (ids === DOC) {
        return Response.json({ states: { [DOC]: "editors_only" } });
      }

      publications.push(ids);

      return reads.available
        ? Response.json({
            states: { [PARENT]: "public" },
            visibility: { [PARENT]: "shown" },
            paths: { [PARENT]: "/work" },
          })
        : new Response(null, { status: 503 });
    }

    if (url.pathname === "/web-studio/api/pages") {
      reads.pageLists += 1;

      return reads.available
        ? Response.json({ docs: [parentPage], hasNextPage: false })
        : new Response(null, { status: 503 });
    }

    return await network.fetch(input, init);
  };

  const values = { family: "standard", summary: "about", parentPage: PARENT };

  await openStudioEditor({
    pageData: { values },
    summaryField: <PageAddressField path="summary" />,
  });

  return reads;
}

function expectAddress() {
  expect(screen.getByText("/work/about")).toBeTruthy();
  expect(screen.getByText("Web address: /work/about")).toBeTruthy();
}

test("the page editor and address field share one lookup for the saved parent", async () => {
  const reads = await openPage({ available: true });

  expect(reads.pageLists).toBe(1);
  expect(reads.publications).toEqual([PARENT]);
  expectAddress();
});

test("retrying after both reads fail asks once more for the saved parent", async () => {
  const reads = await openPage({ available: false });

  expect(reads.pageLists).toBe(1);
  expect(reads.publications).toEqual([PARENT]);
  expect(screen.getByText("Couldn’t check the full address.")).toBeTruthy();
  reads.available = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await pass(500);
  expect(reads.pageLists).toBe(2);
  expect(reads.publications).toEqual([PARENT, PARENT]);
  expectAddress();
});

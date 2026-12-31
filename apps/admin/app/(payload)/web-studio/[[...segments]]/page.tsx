import config from "@payload-config";
import {
  RootPage as renderRootPage,
  generatePageMetadata,
} from "@payloadcms/next/views";
import { connection } from "next/server";
import { getPayload } from "payload";

import { importMap } from "../importMap";

import type { Metadata } from "next";

import { availableStarterFamilies } from "@/src/cms/starters";
import { StudioStarterFamilies } from "@/src/cms-ui/web-studio/flows/studio-templates";
import { requireWebStudioAccess } from "@/src/cms/web-studio-access";
import { WebStudioPageScope } from "@/src/cms-ui/web-studio/shell/web-studio-document";

/** Block: sibling of the preview route, and the Payload admin cannot prerender (see `(payload)/layout.tsx`). */
export const instant = false;

type Args = {
  params: Promise<{
    segments: string[];
  }>;
  searchParams: Promise<{
    [key: string]: string | string[];
  }>;
};

export const generateMetadata = async ({
  params,
  searchParams,
}: Args): Promise<Metadata> => {
  await connection();

  return await generatePageMetadata({ config, params, searchParams });
};

const Page = async ({ params, searchParams }: Args) => {
  await connection();
  // Every render asks the gate, a client navigation included: the layout
  // does not render again then. Rendered for another organization than the
  // open document's, the page shows nothing and reloads (AL-2675, council C1).
  const { segments } = await params;
  // Next passes no segments at Web Studio's home.
  const path = Array.isArray(segments) ? segments : [];

  const access = await requireWebStudioAccess(
    ["/web-studio", ...path.map(encodeURIComponent)].join("/"),
  );

  const showStarters = [
    "",
    "templates",
    "pages/new-from-template",
    "collections/pages/create",
  ].includes(path.join("/"));

  const view = await renderRootPage({
    config,
    importMap,
    params,
    searchParams,
  });

  return (
    <WebStudioPageScope scope={access.scope}>
      {showStarters ? (
        <StudioStarterFamilies
          families={await availableStarterFamilies(
            await getPayload({ config, importMap }),
          )}
        >
          {view}
        </StudioStarterFamilies>
      ) : (
        view
      )}
    </WebStudioPageScope>
  );
};

export default Page;

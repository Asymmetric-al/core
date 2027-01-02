import { redirectInTenant } from "@asym/auth/tenant-server";
import { safeWebStudioNext, WEB_STUDIO_PATH } from "@asym/auth/web-studio";
import { headers } from "next/headers";
import { executeAuthStrategies, getPayload } from "payload";
import { notFound } from "next/navigation";
import config from "@payload-config";
import {
  RootPage as renderRootPage,
  generatePageMetadata,
} from "@payloadcms/next/views";
import { connection } from "next/server";

import { importMap } from "../importMap";

import type { Metadata } from "next";

import { availableStarterFamilies } from "@/src/cms/starters";
import { StudioStarterFamilies } from "@/src/cms-ui/web-studio/flows/studio-templates";
import { LinkedWebsite } from "../../../(auth)/web-studio/organization/linked-website";
import { findLinkedWebsite } from "@/src/cms/website-directory";
import { groupedListQuery } from "@/src/cms/web-studio-list-query";
import { webStudioPage } from "@/src/cms/web-studio-operations";
import { requireWebStudioAccess } from "@/src/cms/web-studio-access";
import { boundedSearchParams } from "@/src/cms/web-studio-native-list";
import { WebStudioUnavailable } from "@/src/cms-ui/web-studio/shell/web-studio-unavailable";
import { WebStudioPageScope } from "@/src/cms-ui/web-studio/shell/web-studio-document";
import { WebStudioShownPage } from "@/src/cms-ui/web-studio/shell/web-studio-shown-page";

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

  const view = webStudioPage((await params).segments);

  if (!view || view === "redirect") {
    return {
      title: view ? "Web Studio" : "Page not found",
      robots: { index: false, follow: false },
    };
  }

  return await generatePageMetadata({ config, params, searchParams });
};

function returnPage(redirect: string | string[] | undefined) {
  const next = safeWebStudioNext(Array.isArray(redirect) ? null : redirect);

  const [path] = next.split("?");
  const segments = path?.slice(WEB_STUDIO_PATH.length + 1);
  const view = webStudioPage(segments ? segments.split("/") : []);

  return view && view !== "redirect" ? next : WEB_STUDIO_PATH;
}

const Page = async ({ params, searchParams }: Args) => {
  await connection();
  // Every render asks the gate, a client navigation included: the layout
  // does not render again then. Rendered for another organization than the
  // open document's, the page shows nothing and reloads (AL-2675, council C1).
  const { segments } = await params;
  // Next passes no segments at Web Studio's home.
  const path = Array.isArray(segments) ? segments : [];

  const view = webStudioPage(path);

  const login = view === "redirect" && path[0] === "login";
  const query = await searchParams;
  const next = login ? returnPage(query.redirect) : null;
  const pathname = [WEB_STUDIO_PATH, ...path.map(encodeURIComponent)].join("/");
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      search.append(key, item);
    }
  }

  const access = await requireWebStudioAccess(
    next ?? (search.size ? `${pathname}?${search}` : pathname),
  );

  if (!view) {
    notFound();
  }

  if (next) {
    const payload = await getPayload({ config, importMap });

    const { user } = await executeAuthStrategies({
      headers: await headers(),
      payload,
    });

    if (!user) {
      return (
        <WebStudioPageScope scope={access.scope}>
          <WebStudioUnavailable />
        </WebStudioPageScope>
      );
    }

    return await redirectInTenant(next);
  }

  if (view === "redirect") {
    return await redirectInTenant(WEB_STUDIO_PATH);
  }

  if (view === "list") {
    const linked = await findLinkedWebsite(
      access.otherWebsites,
      path[1],
      query.notFound,
    );

    if (linked) {
      return (
        <WebStudioPageScope scope={access.scope}>
          <LinkedWebsite
            {...linked}
            tenantId={access.scope.tenantId}
            assignmentId={access.scope.assignmentId}
          />
        </WebStudioPageScope>
      );
    }

    const grouped = groupedListQuery(query);

    if (grouped) {
      return await redirectInTenant(`${pathname}?${grouped}`);
    }
  }

  const boundedSearch = await boundedSearchParams({
    path,
    payload: async () => await getPayload({ config, importMap }),
    search: query,
    userId: access.scope.userId,
  });

  const showStarters = [
    "",
    "templates",
    "pages/new-from-template",
    "collections/pages/create",
  ].includes(path.join("/"));

  const rendered = (
    <WebStudioShownPage>
      {await renderRootPage({
        config,
        importMap,
        params,
        searchParams: Promise.resolve(boundedSearch),
      })}
    </WebStudioShownPage>
  );

  return (
    <WebStudioPageScope scope={access.scope}>
      {showStarters ? (
        <StudioStarterFamilies
          families={await availableStarterFamilies(
            await getPayload({ config, importMap }),
          )}
        >
          {rendered}
        </StudioStarterFamilies>
      ) : (
        rendered
      )}
    </WebStudioPageScope>
  );
};

export default Page;

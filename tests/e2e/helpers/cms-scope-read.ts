import type { APIResponse } from "@playwright/test";
import { z } from "zod";

import { adminBaseURL } from "../base-urls";
import { NO_IDLE_CONNECTION } from "./web-studio";

const list = z.object({
  docs: z.array(
    z.object({ id: z.guid(), tenant: z.guid(), site: z.guid().optional() }),
  ),
  totalDocs: z.number(),
});

type ScopeDocs = z.infer<typeof list>["docs"];

function matchesScope(body: unknown, expected: ScopeDocs) {
  const result = list.safeParse(body);

  if (!result.success) {
    return false;
  }

  const { docs, totalDocs } = result.data;

  return (
    totalDocs === expected.length &&
    docs.length === expected.length &&
    expected.every(({ id, site, tenant }) =>
      docs.some(
        (doc) => doc.id === id && doc.site === site && doc.tenant === tenant,
      ),
    )
  );
}

const studioMessage =
  "Web Studio couldn't verify your access just now. Try again.";

function unavailableSource(body: unknown) {
  if (
    z.object({ code: z.literal("SESSION_UNAVAILABLE") }).safeParse(body).success
  ) {
    return "proxy SESSION_UNAVAILABLE";
  }

  if (z.object({ message: z.literal(studioMessage) }).safeParse(body).success) {
    return studioMessage;
  }

  return null;
}

export async function expectScopeList<
  T extends Pick<APIResponse, "status" | "json">,
>(
  request: {
    get: (
      url: string,
      options: { headers: Record<string, string>; maxRedirects: number },
    ) => Promise<T>;
  },
  collection: "pages" | "media" | "site-presentations",
  params: URLSearchParams,
  expected: ScopeDocs,
) {
  const url = `${adminBaseURL}/web-studio/api/${collection}?${params}`;
  const attempts: string[] = [];

  while (attempts.length < 2) {
    const start = performance.now();

    const response = await request.get(url, {
      headers: NO_IDLE_CONNECTION,
      maxRedirects: 0,
    });

    const elapsed = Math.round(performance.now() - start);
    const status = response.status();

    if (status === 200) {
      if (matchesScope(await response.json().catch(() => null), expected)) {
        return response;
      }

      attempts.push(`200 unexpected scope in ${elapsed} ms`);
      break;
    }

    const source =
      status === 503
        ? unavailableSource(await response.json().catch(() => null))
        : null;

    const check = status === 503 ? ` ${source ?? "unknown"}` : "";
    attempts.push(`${status}${check} in ${elapsed} ms`);

    if (!source) {
      break;
    }
  }

  throw new Error(`GET ${collection} failed: ${attempts.join(" then ")}`);
}

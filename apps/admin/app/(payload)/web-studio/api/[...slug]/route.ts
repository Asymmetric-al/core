import config from "@payload-config";
import {
  REST_DELETE,
  REST_GET,
  REST_OPTIONS,
  REST_PATCH,
  REST_POST,
  REST_PUT,
} from "@payloadcms/next/routes";

import { boundedLists, webStudioRoute } from "@/src/cms/web-studio-api-route";

// Payload's REST routes, under `/web-studio/api` (`routes.api`; plan 5.2).
// Writes must be same-origin (src/cms/web-studio-api-route.ts).
export const GET = webStudioRoute(boundedLists(REST_GET(config)));
export const POST = webStudioRoute(boundedLists(REST_POST(config)));
export const DELETE = webStudioRoute(REST_DELETE(config));
export const PATCH = webStudioRoute(REST_PATCH(config));
export const PUT = webStudioRoute(REST_PUT(config));
export const OPTIONS = webStudioRoute(REST_OPTIONS(config));
export const HEAD = GET;

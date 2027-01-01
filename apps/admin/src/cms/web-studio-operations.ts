const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const WEB_STUDIO_PAGES = new Map([
  ["/", "dashboard"],
  ["/account", "account"],
  ["/templates", "templates"],
  ["/pages/new-from-template", "starter"],
  ["/login", "redirect"],
  ["/logout", "redirect"],
  ["/collections/pages", "list"],
  ["/collections/pages/create", "starter"],
  ["/collections/pages/:id", "document"],
  ["/collections/pages/:id/versions", "versions"],
  ["/collections/pages/:id/versions/:id", "version"],
  ["/collections/navigation", "list"],
  ["/collections/navigation/create", "new"],
  ["/collections/navigation/:id", "document"],
  ["/collections/forms", "list"],
  ["/collections/forms/create", "new"],
  ["/collections/forms/:id", "document"],
  ["/collections/media", "list"],
  ["/collections/media/:id", "document"],
]);

function pattern(segments: readonly string[]) {
  if (
    segments.some(
      (segment) => !segment || segment.includes("/") || segment.includes(":"),
    )
  ) {
    return null;
  }

  return `/${segments.map((segment) => (id.test(segment) ? ":id" : segment)).join("/")}`;
}

export function webStudioPage(segments: readonly string[] = []) {
  const address = pattern(segments);

  return address ? WEB_STUDIO_PAGES.get(address) : undefined;
}

type ApiMethod = "GET" | "POST" | "PATCH" | "DELETE";

function operation(
  method: ApiMethod,
  path: string,
  collection: string,
  purpose: string,
) {
  return { method, path, collection, purpose };
}

export const WEB_STUDIO_OPERATIONS = [
  operation(
    "GET",
    "/principal-links/me",
    "principal-links",
    "Check the editor",
  ),
  operation(
    "GET",
    "/site-presentations",
    "site-presentations",
    "Resolve Site choices",
  ),
  operation("GET", "/pages", "pages", "Choose pages and articles"),
  operation("POST", "/pages", "pages", "Save a new draft"),
  operation("DELETE", "/pages", "pages", "Delete selected pages"),
  operation(
    "POST",
    "/pages/access/:id",
    "pages",
    "Recheck permissions after saving",
  ),
  operation("GET", "/pages/:id", "pages", "Reload a draft"),
  operation("PATCH", "/pages/:id", "pages", "Save a draft"),
  operation("DELETE", "/pages/:id", "pages", "Delete a page"),
  operation("POST", "/pages/:id/duplicate", "pages", "Copy a draft"),
  operation("POST", "/pages/versions/:id", "pages", "Restore a draft"),
  operation("GET", "/page-orders", "page-orders", "Show the page order"),
  operation("POST", "/navigation", "navigation", "Create a menu"),
  operation("PATCH", "/navigation", "navigation", "Edit selected menus"),
  operation("DELETE", "/navigation", "navigation", "Delete selected menus"),
  operation(
    "POST",
    "/navigation/access/:id",
    "navigation",
    "Recheck permissions after saving",
  ),
  operation("PATCH", "/navigation/:id", "navigation", "Save a menu"),
  operation("DELETE", "/navigation/:id", "navigation", "Delete a menu"),
  operation("POST", "/navigation/:id/duplicate", "navigation", "Copy a menu"),
  operation("GET", "/forms", "forms", "Choose a form"),
  operation("POST", "/forms", "forms", "Create a form"),
  operation("PATCH", "/forms", "forms", "Edit selected forms"),
  operation("DELETE", "/forms", "forms", "Delete selected forms"),
  operation(
    "POST",
    "/forms/access/:id",
    "forms",
    "Recheck permissions after saving",
  ),
  operation("PATCH", "/forms/:id", "forms", "Save a form"),
  operation("DELETE", "/forms/:id", "forms", "Delete a form"),
  operation("POST", "/forms/:id/duplicate", "forms", "Copy a form"),
  operation("GET", "/forms/:id/placements", "forms", "List pages using a form"),
  operation("GET", "/media", "media", "Find pictures"),
  operation("PATCH", "/media", "media", "Edit selected pictures"),
  operation(
    "POST",
    "/media/access/:id",
    "media",
    "Recheck permissions after saving",
  ),
  operation("GET", "/media/:id", "media", "Reload a picture"),
  operation("PATCH", "/media/:id", "media", "Save picture details"),
  operation(
    "GET",
    "/payload-locked-documents",
    "payload-locked-documents",
    "Check an editing lock",
  ),
  operation(
    "DELETE",
    "/payload-locked-documents",
    "payload-locked-documents",
    "Release the editor's locks",
  ),
  operation(
    "PATCH",
    "/payload-locked-documents/:id",
    "payload-locked-documents",
    "Take over editing",
  ),
  operation(
    "DELETE",
    "/payload-preferences",
    "payload-preferences",
    "Reset preferences",
  ),
  operation(
    "GET",
    "/payload-preferences/:key",
    "payload-preferences",
    "Load a preference",
  ),
  operation(
    "POST",
    "/payload-preferences/:key",
    "payload-preferences",
    "Save a preference",
  ),
  operation(
    "POST",
    "/web-studio/create-from-template",
    "pages",
    "Start a page or article",
  ),
  operation(
    "POST",
    "/web-studio/media/register",
    "media",
    "Register an upload",
  ),
  operation("POST", "/web-studio/media/remove", "media", "Remove a picture"),
  operation(
    "POST",
    "/web-studio/media/answers",
    "media",
    "Check or answer where a picture may be shown",
  ),
  operation(
    "POST",
    "/web-studio/publish",
    "pages/navigation",
    "Publish a revision",
  ),
  operation(
    "POST",
    "/web-studio/publish-result",
    "pages/navigation",
    "Recover a receipt",
  ),
  operation(
    "POST",
    "/web-studio/withdraw",
    "pages/navigation",
    "Withdraw a release",
  ),
  operation(
    "GET",
    "/web-studio/heads",
    "pages/navigation",
    "Check live revisions",
  ),
  operation(
    "GET",
    "/web-studio/old-addresses",
    "pages",
    "Show old web addresses",
  ),
  operation(
    "GET",
    "/web-studio/address-targets",
    "pages",
    "Find a page for an old address",
  ),
  operation(
    "POST",
    "/web-studio/repair-address",
    "pages",
    "Repair an old web address",
  ),
  operation(
    "GET",
    "/web-studio/page-branch",
    "pages",
    "Review pages that move together",
  ),
  operation(
    "POST",
    "/web-studio/prepare-branch",
    "pages",
    "Prepare pages that move together",
  ),
  operation("POST", "/web-studio/page-order", "pages", "Order pages"),
  operation("GET", "/web-studio/page-publication", "pages", "Show live status"),
  operation(
    "GET",
    "/web-studio/page-history",
    "pages",
    "Show and compare saved versions",
  ),
  operation(
    "GET",
    "/web-studio/menu-history",
    "navigation",
    "Show and compare saved menus",
  ),
  operation(
    "GET",
    "/web-studio/menu-placements",
    "navigation",
    "Show menus that link to a page",
  ),
  operation(
    "GET",
    "/web-studio/editing",
    "payload-locked-documents",
    "Show who is editing",
  ),
  operation(
    "POST",
    "/web-studio/editing",
    "payload-locked-documents",
    "Take over editing",
  ),
  operation(
    "GET",
    "/web-studio/sites",
    "site-presentations",
    "List available Sites",
  ),
  operation(
    "GET",
    "/web-studio/folders",
    "library-folders",
    "Show the content folders",
  ),
  operation(
    "POST",
    "/web-studio/folders",
    "library-folders",
    "Change folders and file pages",
  ),
];

const operations = new Set(
  WEB_STUDIO_OPERATIONS.map(({ method, path }) => `${method} ${path}`),
);

const reservedKeys = new Set(["access", "count", "validate", "versions"]);

function apiPattern(segments: readonly string[]) {
  const [collection, key] = segments;

  if (
    collection === "payload-preferences" &&
    segments.length === 2 &&
    key &&
    /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(key) &&
    !reservedKeys.has(key) &&
    !id.test(key)
  ) {
    return "/payload-preferences/:key";
  }

  return pattern(segments);
}

const knownMethods = new Set([
  "GET",
  "POST",
  "PATCH",
  "DELETE",
  "HEAD",
  "PUT",
  "OPTIONS",
]);

const templates = new Set(WEB_STUDIO_OPERATIONS.map(({ path }) => path));

export function refusalLabel(method: string, segments: readonly string[]) {
  const route = apiPattern(segments);
  const template = route && templates.has(route) ? route : "other";

  return `${knownMethods.has(method) ? method : "other"} ${template}`;
}

export function offeredOperation(
  request: Request,
  segments: readonly string[],
) {
  const pathname = new URL(request.url).pathname;
  const target = `/web-studio/api/${segments.join("/")}`;

  if (pathname !== target && pathname !== `/admin${target}`) {
    return false;
  }

  const readOverride =
    request.method === "POST" &&
    (request.headers.get("X-Payload-HTTP-Method-Override") === "GET" ||
      request.headers.get("X-HTTP-Method-Override") === "GET");

  return operations.has(
    `${readOverride ? "GET" : request.method} ${apiPattern(segments)}`,
  );
}

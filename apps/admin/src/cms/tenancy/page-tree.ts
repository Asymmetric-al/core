import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import {
  hasReservedPagePrefix,
  isReservedPublicPageSlug,
} from "@asym/lib/cms/public-page";
import { APIError } from "payload";
import { z } from "zod";

import { isString, isJsonBodyRecord } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";
import { actorFind } from "../ports/actor-port";
import {
  isServicePortRequest,
  lockPageTree,
  readPagesToPlace,
} from "../ports/service-port";
import { PAGES_BUSY } from "../stale-document";
import { CANONICAL_UUID, idOf } from "./reference-guard";

import type { DocumentRule } from "./tenant-scoped";
import type {
  CollectionAfterErrorHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeOperationHook,
  PayloadRequest,
} from "payload";

const PART_LIMIT = budgetLimit("page.addressPartCharacters");
const PARTS_LIMIT = budgetLimit("page.addressParts");
const ADDRESS_LIMIT = budgetLimit("page.addressCharacters");

const PAGE_TREE_LOCKED_KEY = "webStudioPageTreeLockedId";

export function wasPageTreeLocked(req: PayloadRequest, id: string): boolean {
  return req.context[PAGE_TREE_LOCKED_KEY] === id;
}

type Page = Awaited<ReturnType<typeof lockPageTree>>[number];

function childrenByParent(pages: Page[]) {
  const children = new Map<string, Page[]>();

  for (const page of pages) {
    if (page.parent) {
      const group = children.get(page.parent) ?? [];
      group.push(page);
      children.set(page.parent, group);
    }
  }

  return children;
}

function below(page: string, pages: Page[]) {
  const children = childrenByParent(pages);
  const seen = new Set([page]);
  const pending = [page];

  for (const id of pending) {
    for (const child of children.get(id) ?? []) {
      if (!seen.has(child.id)) {
        seen.add(child.id);
        pending.push(child.id);
      }
    }
  }

  return pending.slice(1);
}

function validateAddressParts(
  title: string,
  parts: string[],
  includesRoot: boolean,
) {
  if (
    parts.some(
      (part) =>
        part.length > PART_LIMIT || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part),
    )
  ) {
    return {
      path: "slug",
      message: `For “${title}”, use up to ${PART_LIMIT} lowercase letters, numbers and single hyphens.`,
    };
  }

  const slug = parts.join("/");

  if (parts.length > PARTS_LIMIT || slug.length > ADDRESS_LIMIT) {
    return {
      path: "slug",
      message: `The address for “${title}” is too long. Use at most ${PARTS_LIMIT} parts and ${ADDRESS_LIMIT} characters in all.`,
    };
  }

  if (
    includesRoot &&
    slug !== "home" &&
    (isReservedPublicPageSlug(slug) || hasReservedPagePrefix(slug))
  ) {
    return {
      path: "slug",
      message: `The address for “${title}” is reserved. Choose another address.`,
    };
  }

  return null;
}

function address(page: Page, tree: Map<string, Page>) {
  let node = page;
  const parts = [page.slug];
  const seen = new Set([page.id]);

  while (node.parent) {
    if (seen.has(node.parent)) {
      return {
        path: "parentPage",
        message: `“${page.title}” can’t go below itself or one of its own pages. Choose another parent.`,
      };
    }

    const parent = tree.get(node.parent);

    if (
      !parent ||
      parent.family !== "standard" ||
      parent.slug === "home" ||
      !["standard", "article"].includes(node.family)
    ) {
      return {
        path: "parentPage",
        message: `Choose an ordinary page on this website above “${page.title}”, or move it to the top level.`,
      };
    }

    seen.add(parent.id);
    parts.unshift(parent.slug);
    node = parent;
  }

  return validateAddressParts(page.title, parts, true);
}

type PageOperation = Parameters<CollectionBeforeOperationHook>[0];

function isPageUpdate(
  hook: PageOperation,
): hook is Extract<PageOperation, { operation: "update" }> {
  const operation: { operation: string } = hook;

  return operation.operation === "update";
}

export const onePagePlacement: CollectionBeforeOperationHook = async (hook) => {
  if (
    !isPageUpdate(hook) ||
    !("where" in hook.args) ||
    !isJsonBodyRecord(hook.args.where) ||
    hook.args.limit === 1 ||
    !["slug", "family", "parentPage"].some((key) =>
      Object.hasOwn(hook.args.data, key),
    )
  ) {
    return hook.args;
  }

  const { args, req } = hook;
  const where = hook.args.where;
  const draft = args.draft === true;

  const matches = isServicePortRequest(req)
    ? await readPagesToPlace(req, where, draft)
    : await actorFind(req, {
        collection: "pages",
        where,
        draft,
        limit: 2,
      });

  if (matches.length > 1) {
    throw new APIError(
      "Change the address of one page at a time.",
      400,
      undefined,
      true,
    );
  }

  return {
    ...args,
    where: { and: [where, { id: { in: matches.map((page) => page.id) } }] },
  };
};

export const pageTreeRule: DocumentRule = async ({
  req,
  merged,
  tenant,
  operation,
  originalDoc,
}) => {
  req.context[PAGE_TREE_LOCKED_KEY] = null;

  const site = idOf(merged.site);

  if (!site || !CANONICAL_UUID.test(site)) {
    return [];
  }

  const parent = idOf(merged.parentPage);
  const title = isString(merged.title) ? merged.title : "This page";
  const slug = isString(merged.slug) ? merged.slug : "";

  if (
    operation === "update" &&
    originalDoc &&
    req.context.isRestoringVersion !== true &&
    originalDoc.slug === merged.slug &&
    idOf(originalDoc.parentPage) === parent &&
    originalDoc.family === merged.family
  ) {
    const refusal = validateAddressParts(title, [slug], parent === null);

    return refusal ? [refusal] : [];
  }

  if (parent && !CANONICAL_UUID.test(parent)) {
    return [{ path: "parentPage", message: "Choose a page on this website." }];
  }

  const id = operation === "update" ? (idOf(originalDoc?.id) ?? "") : "";

  const pages = await lockPageTree(req, {
    tenant,
    site,
    parent,
    id: id || null,
  });

  if (operation === "update" && id) {
    req.context[PAGE_TREE_LOCKED_KEY] = id;
  }

  const tree = new Map(pages.map((page) => [page.id, page]));

  const current = tree.get(id);

  if (
    current &&
    req.context.isRestoringVersion === true &&
    (current.slug !== merged.slug || current.parent !== idOf(merged.parentPage))
  ) {
    return [
      {
        path: "parentPage",
        message: `The address for “${current.title}” changed. Open the page again before restoring it.`,
      },
    ];
  }

  const page = {
    id,
    parent,
    family: isString(merged.family) ? merged.family : "standard",
    slug,
    title,
  };

  const descendants = below(id, pages);

  if (
    descendants.length &&
    (page.slug === "home" || page.family !== "standard")
  ) {
    return [
      {
        path: page.family === "standard" ? "slug" : "family",
        message: "Move or delete the pages below it first.",
      },
    ];
  }

  if (parent && !["standard", "article"].includes(page.family)) {
    return [
      {
        path: "parentPage",
        message: "Keep worker and fund pages at the top level.",
      },
    ];
  }

  const sibling = pages.find(
    (other) =>
      other.id !== id &&
      other.parent === page.parent &&
      other.slug === page.slug,
  );

  if (sibling) {
    return [
      {
        path: "slug",
        message: `“${sibling.title}” already uses this address here. Choose another address for “${page.title}”.`,
      },
    ];
  }

  tree.set(id, page);

  for (const key of [id, ...descendants]) {
    const candidate = tree.get(key);

    if (candidate) {
      const refusal = address(candidate, tree);

      if (refusal) {
        return [
          {
            ...refusal,
            path:
              current && current.parent !== page.parent
                ? "parentPage"
                : refusal.path,
          },
        ];
      }
    }
  }

  return [];
};

export const keepPageChildren: CollectionBeforeDeleteHook = async ({
  id,
  req,
}) => {
  const tenant = readEditingActor(req)?.tenantId ?? null;

  if (!tenant && !isServicePortRequest(req)) {
    return;
  }

  const page = String(id);
  const count = below(page, await lockPageTree(req, { page, tenant })).length;

  if (count > 0) {
    throw new APIError(
      `Move or delete the ${count === 1 ? "page" : `${count} pages`} below it first.`,
      409,
    );
  }
};

const deadlock = z.object({ cause: z.object({ code: z.literal("40P01") }) });

export const answerPagesBusy: CollectionAfterErrorHook = ({ error }) => {
  if (deadlock.safeParse(error).success) {
    return { status: 503, response: { errors: [{ message: PAGES_BUSY }] } };
  }
};

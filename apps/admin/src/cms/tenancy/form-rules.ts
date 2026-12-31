import {
  MISSING_FORM,
  formPreview,
  formProblem,
  publicFormDefinition,
} from "@asym/lib/cms/public-form";
import { APIError } from "payload";
import { z } from "zod";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";
import { actorFind, actorFindOne } from "../ports/actor-port";
import { isServicePortRequest, lockWebsiteForm } from "../ports/service-port";
import { idOf } from "./reference-id";

import type { DocumentRule } from "./tenant-scoped";
import type { CollectionBeforeDeleteHook, PayloadRequest } from "payload";

export async function pagesWithForm(req: PayloadRequest, id: string) {
  const form = await actorFindOne(req, {
    collection: "forms",
    where: { id: { equals: id } },
  });

  const site = idOf(form?.site);

  if (!form || !site) {
    throw new APIError("This form is unavailable.", 404);
  }

  const pages = await actorFind(req, {
    collection: "pages",
    draft: true,
    where: { site: { equals: site } },
    select: { title: true, layout: true },
  });

  return pages.flatMap((page) =>
    isJsonBodyArray(page.layout) &&
    page.layout.some(
      (block) =>
        isJsonBodyRecord(block) &&
        block.blockType === "form" &&
        idOf(block.form) === form.id,
    )
      ? [
          {
            id: page.id,
            title: isString(page.title) ? page.title : "Untitled page",
          },
        ]
      : [],
  );
}

export const protectPlacedForm: CollectionBeforeDeleteHook = async ({
  req,
  id,
}) => {
  if (isServicePortRequest(req)) {
    return;
  }

  const form = await actorFindOne(req, {
    collection: "forms",
    where: { id: { equals: id } },
  });

  const site = idOf(form?.site);

  if (!site || !isString(form?.tenant)) {
    throw new APIError("This form is unavailable.", 404);
  }

  await lockWebsiteForm(req, form.id, form.tenant, site, false);
  const [page] = await pagesWithForm(req, form.id);

  if (page) {
    throw new APIError(
      `This form is on the page “${page.title}”. Remove it there first.`,
      409,
    );
  }
};

export const checkForm: DocumentRule = async ({
  req,
  merged,
  tenant,
  originalDoc,
  operation,
  data,
}) => {
  Reflect.deleteProperty(data, "purposeLocked");
  const parsed = formPreview.safeParse(merged);

  if (!parsed.success) {
    return [
      {
        path:
          parsed.error.issues[0]?.path[0] === "title" ? "title" : "definition",
        message: formProblem(parsed.error),
      },
    ];
  }

  const site = idOf(merged.site);

  if (!site || (operation === "update" && site !== idOf(originalDoc?.site))) {
    return [
      { path: "site", message: "A form stays on the website it was made for." },
    ];
  }

  if (merged.locale !== "en") {
    return [{ path: "locale", message: "Choose English." }];
  }

  if (operation === "update" && isString(originalDoc?.id)) {
    const state = await lockWebsiteForm(
      req,
      originalDoc.id,
      tenant,
      site,
      false,
    );

    const before = publicFormDefinition.safeParse(originalDoc.definition);

    if (
      !state ||
      (state.locked &&
        (!before.success ||
          before.data.purpose !== parsed.data.definition.purpose))
    ) {
      return [
        {
          path: "definition",
          message:
            "This form has been used on a page. Make a new form for a different purpose.",
        },
      ];
    }
  }

  return [];
};

const placement = z.strictObject({
  id: z.string().optional(),
  blockName: z.string().nullish(),
  blockType: z.literal("form"),
  form: z.guid().lowercase(),
});

export const checkFormPlacements: DocumentRule = async ({
  req,
  merged,
  tenant,
}) => {
  const site = idOf(merged.site);

  if (!site || !isJsonBodyArray(merged.layout)) {
    return [];
  }

  const ids = new Map<string, string>();

  for (const [index, block] of merged.layout.entries()) {
    if (!isJsonBodyRecord(block) || block.blockType !== "form") {
      continue;
    }

    const parsed = placement.safeParse(block);
    const path = `layout.${index}.form`;

    if (!parsed.success) {
      return [{ path, message: MISSING_FORM }];
    }

    if (ids.has(parsed.data.form)) {
      return [
        {
          path,
          message:
            "This form is already on the page. Remove one of the two sections.",
        },
      ];
    }

    ids.set(parsed.data.form, path);
  }

  for (const [id, path] of [...ids].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (!(await lockWebsiteForm(req, id, tenant, site, true))) {
      return [{ path, message: MISSING_FORM }];
    }
  }

  return [];
};

import { newPublicForm } from "@asym/lib/cms/public-form";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";

import { handleFormStateLocking } from "../../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/handleFormStateLocking.js";
import { withOrganizationLocks } from "../../../../../apps/admin/src/cms/document-locks";
import {
  EDITING_PATH,
  editingAnswer,
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
  LOCK_GENERATION_HEADER,
} from "../../../../../apps/admin/src/cms/editor-calls";
import { WEB_STUDIO_SAVE_KEY_HEADER } from "../../../../../apps/admin/src/cms/save-key";
import { WEB_STUDIO_LOADED_AT_HEADER } from "../../../../../apps/admin/src/cms/stale-document";

import type { JsonBodyValue } from "../../../../../apps/admin/lib/value-guards";
import type { Editing } from "../../../../../apps/admin/src/cms/editor-calls";
import type { CmsStack, Person } from "../cms-harness";

export type EditedKind = "forms" | "media" | "navigation" | "pages";

export const KINDS = ["pages", "navigation", "media", "forms"] as const;

const TEXT: Record<EditedKind, string> = {
  forms: "title",
  media: "alt",
  navigation: "label",
  pages: "title",
};

export const LOCK_ROWS = `select l.id, l.updated_at as at, u.principal_links_id as holder
  from cms.payload_locked_documents l
  join cms.payload_locked_documents_rels d on d.parent_id=l.id and d.path='document'
  join cms.payload_locked_documents_rels u on u.parent_id=l.id and u.path='user'
  where $1 in (d.pages_id,d.navigation_id,d.media_id,d.forms_id) order by l.updated_at desc`;

const address = `/web-studio/api${EDITING_PATH}`;

const checkForm = withOrganizationLocks(
  async (
    args: Parameters<typeof handleFormStateLocking>[0] & {
      returnLockStatus: boolean;
    },
  ) => (args.returnLockStatus ? await handleFormStateLocking(args) : null),
);

const chosen = (ids: readonly string[]) =>
  ids.map((id, index) => `where[id][in][${index}]=${id}`).join("&");

const signedInAs = (person: Person) =>
  `__Host-sb-example-auth-token=base64-${Buffer.from(
    JSON.stringify({
      access_token: "local",
      refresh_token: "local",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: person.id },
    }),
  ).toString("base64url")}`;

const CORE_ANSWERS = new Map<string, JsonBodyValue>([
  ["/auth/v1/user", {}],
  ["/rest/v1/rpc/web_studio_publish_hold", "clear"],
]);

export const nothingPublished: typeof fetch = async (input, init) => {
  const { pathname } = new URL(new Request(input, init).url);
  const answer = CORE_ANSWERS.get(pathname);

  if (answer === undefined) {
    throw new Error("Unexpected request to Core");
  }

  return Response.json(answer);
};

export function editingCalls(stack: () => CmsStack) {
  const ask = async (
    person: Person,
    kind: EditedKind,
    id: string,
    tab: string = randomUUID(),
  ) =>
    await stack().restAs(
      person,
      "GET",
      `${address}?collection=${kind}&id=${id}`,
      undefined,
      { headers: { [EDITOR_CALL_HEADER]: `${tab}:1` } },
    );

  return {
    ask,
    changesAll: async (
      person: Person,
      kind: EditedKind,
      ids: readonly string[],
      text = "Changed in the list",
    ) =>
      await stack().restAs(
        person,
        "PATCH",
        `/web-studio/api/${kind}?depth=0&limit=0&${chosen(ids)}`,
        { [TEXT[kind]]: text },
      ),
    deletes: async (person: Person, kind: EditedKind, id: string) =>
      await stack().restAs(
        person,
        "DELETE",
        `/web-studio/api/${kind}/${id}?depth=0`,
        undefined,
        { extraCookie: signedInAs(person) },
      ),
    deletesAll: async (
      person: Person,
      kind: EditedKind,
      ids: readonly string[],
    ) =>
      await stack().restAs(
        person,
        "DELETE",
        `/web-studio/api/${kind}?depth=0&${chosen(ids)}`,
        undefined,
        { extraCookie: signedInAs(person) },
      ),
    locksOf: async (id: string) =>
      (
        await stack().admin.query<{ id: string; at: Date; holder: string }>(
          LOCK_ROWS,
          [id],
        )
      ).rows,
    leaves: async (
      person: Person,
      kind: EditedKind,
      id: string,
      tab: string,
      order: number,
    ) =>
      await stack().restAs(
        person,
        "DELETE",
        `/web-studio/api/payload-locked-documents?depth=0&where[document.value][equals]=${id}&where[document.relationTo][equals]=${kind}&where[user.value][equals]=${person.id}`,
        undefined,
        { headers: { [EDITOR_LEFT_HEADER]: `${tab}:${order}` } },
      ),
    saves: async (
      person: Person,
      kind: EditedKind,
      id: string,
      { generation, savedAt }: Pick<Editing, "generation" | "savedAt">,
      tab: string,
      text = "My words",
    ) =>
      await stack().restAs(
        person,
        "PATCH",
        `/web-studio/api/${kind}/${id}?depth=0&draft=true`,
        { [TEXT[kind]]: text },
        {
          headers: {
            [EDITOR_CALL_HEADER]: `${tab}:3`,
            [LOCK_GENERATION_HEADER]: String(generation),
            [WEB_STUDIO_LOADED_AT_HEADER]: savedAt,
            [WEB_STUDIO_SAVE_KEY_HEADER]: randomUUID(),
          },
        },
      ),
    seenBy: async (
      person: Person,
      kind: EditedKind,
      id: string,
      tab?: string,
    ): Promise<Editing> => {
      const { json, status } = await ask(person, kind, id, tab);
      expect(status, JSON.stringify(json)).toBe(200);

      return editingAnswer.parse(json);
    },
    takeOver: async (
      person: Person,
      kind: EditedKind,
      id: string,
      { generation, holder, savedAt }: Editing,
      tab: string = randomUUID(),
    ) =>
      await stack().restAs(
        person,
        "POST",
        address,
        { collection: kind, id, generation, holder, savedAt },
        { headers: { [EDITOR_CALL_HEADER]: `${tab}:2` } },
      ),
    types: async (person: Person, kind: EditedKind, id: string, tab: string) =>
      await checkForm({
        req: await stack().reqFor(
          person,
          new Headers({ [EDITOR_CALL_HEADER]: `${tab}:1` }),
        ),
        collectionSlug: kind,
        id,
        returnLockStatus: true,
        updateLastEdited: true,
      }),
  };
}

export function editedDocuments(
  stack: () => CmsStack,
  { site, tenant }: { site: string; tenant: string },
): Record<EditedKind, () => Promise<{ id: string }>> {
  return {
    forms: async () => {
      const form = await stack().service.serviceCreate(stack().payload, {
        collection: "forms",
        data: {
          site,
          tenant,
          title: "Contact",
          definition: newPublicForm("general_inquiry"),
        },
      });

      stack().created.push(["forms", form.id]);

      return form;
    },
    media: async () => await stack().media(tenant),
    navigation: async () => {
      await stack().admin.query("delete from cms.navigation where site_id=$1", [
        site,
      ]);

      return await stack().navigation(tenant, site);
    },
    pages: async () => await stack().page(tenant, site),
  };
}

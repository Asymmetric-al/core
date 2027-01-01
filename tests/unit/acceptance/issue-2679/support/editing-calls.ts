import { randomUUID } from "node:crypto";
import { expect } from "vitest";

import { handleFormStateLocking } from "../../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/handleFormStateLocking.js";
import { withOrganizationLocks } from "../../../../../apps/admin/src/cms/document-locks";
import {
  EDITING_PATH,
  editingAnswer,
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
} from "../../../../../apps/admin/src/cms/editor-calls";

import type { Editing } from "../../../../../apps/admin/src/cms/editor-calls";
import type { CmsStack, Person } from "../cms-harness";

export type EditedKind = "forms" | "media" | "navigation" | "pages";

const address = `/web-studio/api${EDITING_PATH}`;

const checkForm = withOrganizationLocks(
  async (
    args: Parameters<typeof handleFormStateLocking>[0] & {
      returnLockStatus: boolean;
    },
  ) => (args.returnLockStatus ? await handleFormStateLocking(args) : null),
);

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

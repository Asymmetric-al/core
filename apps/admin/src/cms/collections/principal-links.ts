import { Forbidden } from "payload";

import { isPlainObject, isString } from "../../../lib/value-guards";
import {
  canPublishWebStudio,
  PRINCIPAL_LINKS_SLUG,
  readCmsActor,
} from "../access/tenant-context";
import { createSupabaseAuthStrategy } from "../auth/supabase-strategy";
import { clearWebStudioTenantOnLogout } from "../auth/web-studio-logout";
import {
  isStudioWebsitesUnavailable,
  isWebStudioUnavailable,
} from "../auth/web-studio-refusal";
import { discardSuppliedId } from "../tenancy/tenant-scoped";

import type { Access, CollectionConfig, FieldHook, TypeWithID } from "payload";

const ownRowOnly: Access = ({ req }) =>
  req.user?.collection === PRINCIPAL_LINKS_SLUG && isString(req.user.id)
    ? { id: { equals: req.user.id } }
    : false;

const nobody: Access = () => false;

const ownAddressOnly: FieldHook<TypeWithID, string | null | undefined> = ({
  originalDoc,
  req,
  value,
}) => (!req.user || originalDoc?.id === req.user.id ? value : null);

export const PrincipalLinks: CollectionConfig = {
  slug: PRINCIPAL_LINKS_SLUG,
  labels: { singular: "Person", plural: "People" },
  authorship: false,
  versions: false,
  admin: {
    useAsTitle: "email",
    hidden: true,
    enableRichTextLink: false,
    enableRichTextRelationship: false,
  },
  access: {
    read: ownRowOnly,
    create: nobody,
    update: nobody,
    delete: nobody,
  },
  auth: {
    disableLocalStrategy: true,
    strategies: [createSupabaseAuthStrategy()],
  },
  hooks: {
    beforeOperation: [discardSuppliedId(true)],
    afterLogout: [clearWebStudioTenantOnLogout],
    afterMe: [
      ({ req, response }) => {
        if (
          !req.user &&
          (isWebStudioUnavailable(req) || isStudioWebsitesUnavailable(req))
        ) {
          throw new Forbidden(req.t);
        }

        const res: unknown = response;

        if (isPlainObject(res) && "user" in res && isPlainObject(res.user)) {
          Object.assign(res.user, {
            canPublish: canPublishWebStudio(readCmsActor(req)),
          });
        }

        return response;
      },
    ],
  },
  fields: [
    {
      name: "email",
      type: "text",
      admin: { readOnly: true },
      hooks: { afterRead: [ownAddressOnly] },
    },
  ],
};

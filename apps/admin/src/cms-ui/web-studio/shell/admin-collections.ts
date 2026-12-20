import { isPlainObject } from "../../../../lib/value-guards";

import type { Permission, SanitizedPermissions } from "payload";

type CollectionActionPermission = Permission | boolean | undefined;

type CollectionPermissionsMap =
  | Pick<SanitizedPermissions, "collections">
  | {
      collections?: Record<
        string,
        {
          read?: CollectionActionPermission;
          create?: CollectionActionPermission;
          update?: CollectionActionPermission;
        }
      >;
    };

function hasCollectionPermission(value: CollectionActionPermission): boolean {
  if (value === true) {
    return true;
  }

  return isPlainObject(value) && value.permission;
}

/**
 * Payload's own nav rule: a collection is listed when the user may read any
 * of it. Payload keeps a tenant-scoped read as `{ permission: true, where }`
 * (only an unrestricted read collapses to `true`), so a strict `=== true`
 * would hide these lists from every tenant admin.
 */
export function canReadCollection(
  permissions: CollectionPermissionsMap | null | undefined,
  slug: string,
): boolean {
  return hasCollectionPermission(permissions?.collections?.[slug]?.read);
}

/**
 * Whether the user may create documents in a collection: Payload's sanitized
 * `create` permission, `true` or `{ permission: true }`.
 */
export function canCreateCollection(
  permissions: CollectionPermissionsMap | null | undefined,
  slug: string,
): boolean {
  return hasCollectionPermission(permissions?.collections?.[slug]?.create);
}

export function canUpdateCollection(
  permissions: CollectionPermissionsMap | null | undefined,
  slug: string,
): boolean {
  return hasCollectionPermission(permissions?.collections?.[slug]?.update);
}

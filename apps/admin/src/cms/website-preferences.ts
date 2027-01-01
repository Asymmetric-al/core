import { APIError } from "payload";
import { PREFERENCE_KEYS } from "payload/shared";

import { readEditingActor } from "./access/tenant-context";
import { isString } from "../../lib/value-guards";

import type {
  Access,
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
  PayloadRequest,
  SanitizedConfig,
  Where,
} from "payload";

const prefix = "ws-activity.";

const keys = [
  PREFERENCE_KEYS.PINNED_DOCUMENTS,
  PREFERENCE_KEYS.RECENTLY_VIEWED,
];

type Website = { tenantId: string; siteId?: string | null };

function activityKey(value: unknown): value is string {
  return keys.some((key) => key === value);
}

function storedKey(scope: Website, key: string) {
  return `${prefix}${scope.tenantId}.${scope.siteId ?? "none"}.${key}`;
}

function unavailable(): never {
  throw new APIError(
    "Web Studio couldn’t check the website for this list.",
    409,
  );
}

async function findScope(
  req: PayloadRequest,
  owner: string | undefined,
): Promise<Website> {
  const actor = readEditingActor(req);

  if (actor) {
    return actor;
  }

  if (req.user || !owner) {
    return unavailable();
  }

  const { decideWebStudioRequest, readWebStudioSelection } =
    await import("./web-studio-access");

  const { signedIn } = await decideWebStudioRequest();

  if (signedIn.kind !== "signed_in" || signedIn.userId !== owner) {
    return unavailable();
  }

  const selected = await readWebStudioSelection();

  return selected.kind === "selected" ? selected : unavailable();
}

function equality(filter: Where, field: string) {
  const condition = filter[field];

  return condition && !Array.isArray(condition) ? condition.equals : undefined;
}

const scopeListFilter: CollectionBeforeOperationHook = async ({
  args,
  req,
}) => {
  if (!("where" in args) || !args.where) {
    return;
  }

  const clauses = args.where.and ?? [args.where];
  const entry = clauses.find((item) => activityKey(equality(item, "key")));
  const key = entry && equality(entry, "key");

  if (!entry || !activityKey(key)) {
    return;
  }

  const owner = clauses.find((item) => item["user.value"]);
  const ownerId = owner && equality(owner, "user.value");
  const scope = await findScope(req, isString(ownerId) ? ownerId : undefined);

  entry.key = { equals: storedKey(scope, key) };
};

const writeList: CollectionBeforeChangeHook<{
  id: string | number;
  key?: string;
}> = ({ req, data, operation, originalDoc }) => {
  if (!activityKey(data.key)) {
    return data;
  }

  const actor = readEditingActor(req);

  if (!actor) {
    return unavailable();
  }

  const key = storedKey(actor, data.key);

  if (operation === "update" && originalDoc?.key !== key) {
    return unavailable();
  }

  return { ...data, key };
};

function currentLists(access: Access): Access {
  return async (args) => {
    const owned = await access(args);
    const actor = readEditingActor(args.req);

    if (owned === false || !actor) {
      return false;
    }

    const visible: Where = {
      or: [
        { key: { in: keys.map((key) => storedKey(actor, key)) } },
        {
          and: [{ key: { not_in: keys } }, { key: { not_like: `${prefix}%` } }],
        },
      ],
    };

    return owned === true ? visible : { and: [owned, visible] };
  };
}

export function keepActivityOnWebsite(config: SanitizedConfig) {
  const preferences = config.collections.find(
    ({ slug }) => slug === "payload-preferences",
  );

  if (!preferences) {
    throw new Error("Missing Web Studio preferences");
  }

  for (const operation of ["read", "update", "delete"] as const) {
    preferences.access[operation] = currentLists(preferences.access[operation]);
  }

  preferences.hooks = {
    ...preferences.hooks,
    beforeOperation: [
      ...(preferences.hooks.beforeOperation ?? []),
      scopeListFilter,
    ],
    beforeChange: [...(preferences.hooks.beforeChange ?? []), writeList],
  };

  for (const endpoint of preferences.endpoints === false
    ? []
    : preferences.endpoints) {
    if (endpoint.path !== "/:key") {
      continue;
    }

    const handle = endpoint.handler;
    endpoint.handler = async (req) => {
      const key = req.routeParams?.key;

      if (isString(key) && key.startsWith(prefix)) {
        return Response.json({ message: "Not found" }, { status: 404 });
      }

      if (activityKey(key) && req.user) {
        const actor = readEditingActor(req);

        if (!actor) {
          return unavailable();
        }

        req.routeParams = { ...req.routeParams, key: storedKey(actor, key) };
      }

      return await handle(req);
    };
  }

  return config;
}

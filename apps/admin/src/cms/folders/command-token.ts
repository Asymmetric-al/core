import { isObjectValue } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";

import type { CmsActor } from "../access/tenant-context";
import type { PayloadRequest } from "payload";

const FOLDER_COMMAND_CONTEXT_KEY = "webStudioFolderCommand";

type ActiveFolderCommand = {
  tenantId: string;
  userId: string;
};

const activeCommands = new WeakMap<object, ActiveFolderCommand>();

export function hasActiveFolderCommand(req: PayloadRequest): boolean {
  const actor = readEditingActor(req);

  if (!actor) {
    return false;
  }

  const token = req.context?.[FOLDER_COMMAND_CONTEXT_KEY];

  if (!isObjectValue(token)) {
    return false;
  }

  const command = activeCommands.get(token);

  return (
    command !== undefined &&
    command.tenantId === actor.tenantId &&
    command.userId === actor.userId
  );
}

export async function withFolderCommandContext<T>(
  req: PayloadRequest,
  actor: CmsActor,
  run: () => Promise<T>,
): Promise<T> {
  const token = {};
  const previous = req.context[FOLDER_COMMAND_CONTEXT_KEY];
  activeCommands.set(token, { tenantId: actor.tenantId, userId: actor.userId });
  req.context[FOLDER_COMMAND_CONTEXT_KEY] = token;

  try {
    return await run();
  } finally {
    activeCommands.delete(token);

    if (previous === undefined) {
      Reflect.deleteProperty(req.context, FOLDER_COMMAND_CONTEXT_KEY);
    } else {
      req.context[FOLDER_COMMAND_CONTEXT_KEY] = previous;
    }
  }
}

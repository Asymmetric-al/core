import { AsyncLocalStorage } from "node:async_hooks";

import { readServerSessionSignal } from "@asym/auth/tenant-server";
import { after } from "next/server";

import { HIDE_VALUES_COOKIE, hidesValues } from "./hide-values";
import type { ImportHandlerPorts } from "./import-handlers";

const LIVE_PORTS: ImportHandlerPorts = {
  hidesValues: async (request, subject) =>
    hidesValues(
      request.cookies.get(HIDE_VALUES_COOKIE)?.value,
      subject,
      await readServerSessionSignal(),
    ),
  later: after,
};

const scope = new AsyncLocalStorage<ImportHandlerPorts>();

export const importPorts = (): ImportHandlerPorts =>
  scope.getStore() ?? LIVE_PORTS;

export const runWithImportPorts = <Answer>(
  ports: ImportHandlerPorts,
  run: () => Answer,
): Answer => scope.run(ports, run);

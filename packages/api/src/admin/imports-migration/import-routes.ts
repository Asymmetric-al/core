import { importPorts } from "./import-bindings";
import { createImportHandlers } from "./import-handlers";
import { withImportsOperation } from "./with-imports-operation";

const handlers = () => createImportHandlers(importPorts());

export const kinds = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().kinds({ auth, request, client: sessionClient }),
);

export const start = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().start({ auth, request, client: sessionClient }),
);

export const view = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().view({ auth, request, client: sessionClient }),
);

export const fileStart = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().fileStart({ auth, request, client: sessionClient }),
);

export const upload = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().upload({ auth, request, client: sessionClient }),
  { fileBytes: true },
);

export const headerRow = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().headerRow({ auth, request, client: sessionClient }),
);

export const columns = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().columns({ auth, request, client: sessionClient }),
);

export const plan = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().plan({ auth, request, client: sessionClient }),
);

export const problems = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().problems({ auth, request, client: sessionClient }),
);

export const rows = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().rows({ auth, request, client: sessionClient }),
);

export const decide = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().decide({ auth, request, client: sessionClient }),
);

export const confirm = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().confirm({ auth, request, client: sessionClient }),
);

export const outcomes = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().outcomes({ auth, request, client: sessionClient }),
);

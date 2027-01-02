import { loadFieldPolicies } from "../../field-policies/reader";
import type { ReviewPerson } from "../../identity/tenant-guard";
import { accessSubject } from "./data-tools-access";
import { importPorts } from "./import-bindings";
import { createImportHandlers } from "./import-handlers";
import { refusal } from "./outcome-codes";
import { RESULTS_RECORD } from "./results-record";
import { withImportsOperation } from "./with-imports-operation";
import type { ImportsOperationContext } from "./with-imports-operation";

const reviewPerson = ({
  assignment,
  userId,
}: ImportsOperationContext["auth"]): ReviewPerson => {
  if (!assignment) {
    throw refusal("access_refused");
  }

  return { assignmentId: assignment.assignmentId, userId };
};

const handlers = () => createImportHandlers(importPorts());

export const kinds = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().kinds({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const start = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().start({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const view = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().view({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const fileStart = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().fileStart({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const startUpload = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().startUpload({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const nextPart = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().nextPart({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const cancelUpload = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().cancelUpload({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const readAgain = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().readAgain({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const letters = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().letters({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const headerRow = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().headerRow({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const columns = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().columns({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const chooseValue = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().chooseValue({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const saveColumns = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().saveColumns({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const saveFileChoice = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().saveFileChoice({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const mode = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().mode({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const clear = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().clear({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const plan = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().plan({
      assignment: reviewPerson(auth),
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const problems = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().problems({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const values = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().values({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const rows = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().rows({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const heldRows = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().heldRows({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const leaveOutHeldRow = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().leaveOutHeldRow({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const downloadRows = withImportsOperation(
  async ({ auth, request, sessionClient, audit }) =>
    await handlers().downloadRows(
      {
        subject: accessSubject(auth),
        assignment: reviewPerson(auth),
        request,
        client: sessionClient,
      },
      audit,
    ),
);

export const downloadResults = withImportsOperation(
  async ({ auth, request, sessionClient, audit }) => {
    const { assignment } = auth;
    const person = reviewPerson(auth);

    if (!assignment) {
      throw refusal("access_refused");
    }

    return await handlers().downloadResults(
      {
        subject: accessSubject(auth),
        assignment: person,
        request,
        client: sessionClient,
      },
      {
        assignment,
        audit,
        policies: async () =>
          await loadFieldPolicies({ sessionClient, ...RESULTS_RECORD }),
      },
    );
  },
);

export const editRows = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().editRows({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const decide = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().decide({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const confirm = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().confirm({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const resume = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().resume({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const discard = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().discard({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const rename = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().rename({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const end = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().end({
      subject: accessSubject(auth),
      request,
      client: sessionClient,
    }),
);

export const prepareReversal = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().prepareReversal({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const confirmReversal = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().confirmReversal({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const stopReversal = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().stopReversal({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const resumeReversal = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().resumeReversal({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const reversal = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().reversal({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const reversalItems = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().reversalItems({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

export const outcomes = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    await handlers().outcomes({
      subject: accessSubject(auth),
      assignment: reviewPerson(auth),
      request,
      client: sessionClient,
    }),
);

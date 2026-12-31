import { AGENT_ENDPOINT_PATH } from "../../../../packages/auth/agent-paths";
import { ASYM_CLIENT } from "../../../../packages/api/src/agent-access/known-client";
import { AGENT_TOOLS } from "../../../../packages/api/src/agent-endpoint/tools";

export const ENDPOINT_FOR_CLI = `${JSON.stringify(
  {
    clientId: ASYM_CLIENT.clientId,
    endpointPath: AGENT_ENDPOINT_PATH,
    commands: AGENT_TOOLS.map(({ entry, described }) => ({
      name: entry.name,
      tool: described.name,
      title: described.title,
      description: described.description,
      readOnly: described.annotations.readOnlyHint,
      input: described.inputSchema,
      answer: described.outputSchema,
    })),
  },
  null,
  2,
)}\n`;

import { inMemorySupportHubAdapter } from "../../src/admin/support-hub/adapter";

const agentId = "agent-emily-thompson";

const adapter = {
  ...inMemorySupportHubAdapter,
  agents: {
    async list() {
      const agents = await inMemorySupportHubAdapter.agents.list();

      return agents.map((agent) =>
        agent.id === agentId ? { ...agent, name: "Avery" } : agent,
      );
    },
  },
};

export async function seedSupportMacro() {
  const label = await adapter.labels.save({
    name: "Receipts",
    slug: "receipts",
    tone: "blue",
    description: null,
  });

  const macro = await adapter.macros.save({
    name: "Route receipts",
    description: null,
    ownerAgentId: null,
    actions: [
      { kind: "assign_agent", agentId },
      { kind: "add_label", labelId: label.id },
      { kind: "assign_team", teamId: "team-secret" },
    ],
  });

  const input = {
    conversationId: "conv-failed-receipt",
    macroId: macro.id,
    authorAgentId: "author",
  };

  return { adapter, agentId, input };
}

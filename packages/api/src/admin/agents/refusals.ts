interface Refusal {
  readonly status: 400 | 403 | 404 | 409 | 422 | 429;
  readonly error: string;
}

export const AGENT_REFUSALS = {
  AGENT_CONNECTIONS_OFF: {
    status: 409,
    error: "Connecting programs is switched off.",
  },
  AGENT_REQUEST_INVALID: {
    status: 400,
    error: "This request isn't complete. Start again in the program.",
  },
  AGENT_REQUEST_LIMIT: {
    status: 429,
    error:
      "You started too many connections in the last hour. Try again later.",
  },
  AGENT_REQUEST_OVER: {
    status: 409,
    error: "This request is over. Start again in the program.",
  },
  AGENT_PROGRAM_UNREADABLE: {
    status: 422,
    error:
      "Core can't check who this program is. Try again, or ask the people who make it.",
  },
  AGENT_PROGRAM_UNREAD: {
    status: 409,
    error: "Core hasn't checked who this program is. Load this page again.",
  },
  AGENT_ADDRESS_CHANGED: {
    status: 409,
    error:
      "This isn't the web address your organization's agents use now. Check the address in the program and start again there.",
  },
  AGENT_NOT_YOURS: {
    status: 403,
    error: "Only the person who made this agent can do that.",
  },
  AGENT_STOPPED: {
    status: 409,
    error: "This agent was stopped. Make a new one.",
  },
  AGENT_ENTITY_NOT_HELD: {
    status: 403,
    error: "You don't work in this Legal Entity any more. Choose another one.",
  },
  AGENT_RIGHT_NOT_USABLE: {
    status: 409,
    error: "What this agent can use has changed. Look at its rights again.",
  },
  AGENT_CONNECTION_LIMIT: {
    status: 409,
    error: "This agent already has 5 connections. Disconnect one first.",
  },
  AGENT_NAME_INVALID: {
    status: 400,
    error: "Give the agent a name of 1 to 120 characters.",
  },
  AGENT_NAME_TAKEN: {
    status: 409,
    error:
      "Another agent of your organization already has this name. Choose another one.",
  },
  AGENT_ID_TAKEN: {
    status: 409,
    error: "This agent couldn't be made. Close this window and start again.",
  },
  AGENT_LIMIT_REACHED: {
    status: 409,
    error: "Your organization already has 50 agents. Stop one first.",
  },
  AGENT_END_NOT_LATER: {
    status: 400,
    error: "That last day is over already. Choose today or a later day.",
  },
  AGENT_RIGHT_NOT_OFFERED: {
    status: 403,
    error: "Agents can't have this right.",
  },
  AGENT_RIGHT_NOT_HELD: {
    status: 403,
    error: "You can give an agent only a right you have yourself.",
  },
  AGENT_CHANGED: {
    status: 409,
    error: "This agent was changed in the meantime. Look at it again.",
  },
  AGENT_BUSY: {
    status: 409,
    error: "Something else is changing this right now. Try again.",
  },
  AGENT_NOT_FOUND: {
    status: 404,
    error: "This isn't here any more. Load the page again.",
  },
} as const satisfies Record<string, Refusal>;

export type AgentRefusalCode = keyof typeof AGENT_REFUSALS;

export function isAgentRefusalCode(code: string): code is AgentRefusalCode {
  return Object.hasOwn(AGENT_REFUSALS, code);
}

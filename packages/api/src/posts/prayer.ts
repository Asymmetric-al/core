import { createReactionRouteHandlers } from "./reaction-route-handlers";

export const { POST, DELETE } = createReactionRouteHandlers({
  apply: {
    kind: "pray",
    failureMessage: "Failed to register prayer",
  },
  remove: {
    kind: "unpray",
    failureMessage: "Failed to remove prayer",
  },
});

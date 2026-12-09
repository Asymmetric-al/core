import { createReactionRouteHandlers } from "./reaction-route-handlers";

export const { POST, DELETE } = createReactionRouteHandlers({
  apply: {
    kind: "like",
    failureMessage: "Failed to register like",
  },
  remove: {
    kind: "unlike",
    failureMessage: "Failed to remove like",
  },
});

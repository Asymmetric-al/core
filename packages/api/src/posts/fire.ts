import { createReactionRouteHandlers } from "./reaction-route-handlers";

export const { POST, DELETE } = createReactionRouteHandlers({
  apply: {
    kind: "fire",
    failureMessage: "Failed to register fire reaction",
  },
  remove: {
    kind: "unfire",
    failureMessage: "Failed to remove fire reaction",
  },
});

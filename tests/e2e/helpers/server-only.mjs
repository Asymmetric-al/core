import { plugin } from "bun";

plugin({
  name: "server-only",
  setup(builder) {
    builder.module("server-only", () => ({ exports: {}, loader: "object" }));
  },
});

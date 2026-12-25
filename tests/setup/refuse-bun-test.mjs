throw new Error(
  "Core's tests don't run with `bun test`: it skips the unit network guard. Use `bun run test:unit <file>`.",
);

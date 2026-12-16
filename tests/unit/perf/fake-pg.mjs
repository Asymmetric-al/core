import { plugin } from "bun";

const origin = process.env.TP3_FAKE_COUNTER_ORIGIN;

if (new URL(origin).hostname !== "127.0.0.1") {
  throw new Error("Expected local fixture");
}

class Client {
  connect() {
    return Promise.resolve();
  }
  end() {
    return Promise.resolve();
  }
  async query(sql) {
    const path = sql.includes("platform.environment_kind")
      ? "/marker"
      : "/counter";

    const response = await fetch(new URL(path, origin));

    return { rows: await response.json() };
  }
}

plugin({
  name: "tp3-test-counter",
  setup(builder) {
    builder.module("pg", () => ({
      exports: { default: { Client }, Client },
      loader: "object",
    }));
  },
});

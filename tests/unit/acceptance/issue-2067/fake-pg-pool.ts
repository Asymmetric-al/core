import type {
  ConnectionConfig,
  QueryArg,
  FakePgResult,
  createFakeClient,
} from "./fake-postgres";

export function createFakePool(Client: ReturnType<typeof createFakeClient>) {
  return class Pool {
    private readonly config: ConnectionConfig;
    constructor(config?: ConnectionConfig) {
      this.config = config;
    }

    async connect() {
      const client = new Client(this.config);
      await client.connect();

      return client;
    }

    async query(arg: QueryArg, values?: unknown[]): Promise<FakePgResult> {
      const client = await this.connect();

      try {
        return await client.query(arg, values);
      } finally {
        client.release();
      }
    }

    async end(): Promise<void> {
      return undefined;
    }

    on(): this {
      return this;
    }
  };
}

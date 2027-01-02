import { withRequestStore } from "../../packages/api/tests/unit/next-request-store";
import { AfterContext } from "next/dist/server/after/after-context";
import { AfterRunner } from "next/dist/server/after/run-with-after";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { NextRequest } from "next/server";

export async function runCmsRequest(
  request: Request,
  handle: () => Promise<Response>,
) {
  const incoming = new NextRequest(request.url, {
    headers: request.headers,
    method: request.method,
  });

  const runner = new AfterRunner();

  const response = await withRequestStore(incoming, () => {
    const work = workAsyncStorage.getStore();

    if (!work) {
      throw new Error("Expected the Web Studio request store");
    }

    const afterContext = new AfterContext(runner.context);

    return workAsyncStorage.run({ ...work, afterContext }, handle);
  });

  return { response, close: () => runner.executeAfter() };
}

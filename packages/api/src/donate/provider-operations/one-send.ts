import type { Stripe } from "stripe";
import { z } from "zod";

export const ONE_SEND_REFUSED = "ASYM_ONE_SEND_REFUSED";

export type OneSendHeaders = Record<string, string | string[]>;

type StripeClientConfig = NonNullable<ConstructorParameters<typeof Stripe>[1]>;

export type OneSendTransport = NonNullable<StripeClientConfig["httpClient"]>;

export type OneSendResponse = Awaited<
  ReturnType<OneSendTransport["makeRequest"]>
>;

export type OneSend = {
  client: OneSendTransport;
  status: () => number | undefined;
  headers: () => OneSendHeaders | undefined;
  calls: () => number;
};

const plainObjectSchema = z.object({}).loose();

export function createOneSend(transport: OneSendTransport): OneSend {
  let calls = 0;
  let status: number | undefined;
  let headers: OneSendHeaders | undefined;

  const client: OneSendTransport = {
    getClientName: () => transport.getClientName(),
    async makeRequest(
      host,
      port,
      path,
      method,
      requestHeaders,
      requestData,
      protocol,
      timeout,
    ) {
      calls += 1;

      if (calls > 1) {
        throw Object.assign(
          new Error("This call already sent its one request to the provider."),
          { code: ONE_SEND_REFUSED },
        );
      }

      const response = await transport.makeRequest(
        host,
        port,
        path,
        method,
        requestHeaders,
        requestData,
        protocol,
        timeout,
      );

      status = response.getStatusCode();
      headers = response.getHeaders();

      return {
        getStatusCode: () => response.getStatusCode(),
        getHeaders: () => response.getHeaders(),
        getRawResponse: () => response.getRawResponse(),
        toStream: (streamCompleteCallback) =>
          response.toStream(streamCompleteCallback),
        async toJSON() {
          const parsed: unknown = await response.toJSON();

          if (
            parsed !== null &&
            !Array.isArray(parsed) &&
            !plainObjectSchema.safeParse(parsed).success
          ) {
            throw new TypeError("Provider JSON response body was a primitive.");
          }

          return parsed;
        },
      };
    },
  };

  return {
    client,
    status: () => status,
    headers: () => headers,
    calls: () => calls,
  };
}

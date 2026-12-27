import type { AdmissionState } from "./fixtures";

export function sessionClient(state: AdmissionState) {
  return {
    createServerClient: (
      _url: string,
      _key: string,
      options: {
        cookies: {
          setAll: (
            cookies: { name: string; value: string }[],
            headers: Record<string, string>,
          ) => void;
        };
      },
    ) => ({
      auth: {
        getUser: async () => {
          state.sessionReads += 1;

          if (state.refreshCookie) {
            options.cookies.setAll([{ name: "sb-refreshed", value: "fresh" }], {
              "Cache-Control": "private, no-store",
            });
          }

          return { data: { user: state.userId ? { id: state.userId } : null } };
        },
      },
      rpc: async (fn: string) => {
        if (fn !== "current_user_assignments") {
          throw new Error(fn);
        }

        return { data: state.rows, error: null };
      },
    }),
  };
}

export function lookupClient(state: AdmissionState) {
  return {
    createClient: () => {
      if (state.offMode) {
        throw new Error("no lookup client when the switch is off");
      }

      state.lookupClients += 1;

      return {
        rpc: (fn: string, args: { p_host: string }) => {
          if (fn !== "resolve_verified_host") {
            throw new Error(fn);
          }

          state.lookups.push(args.p_host);
          const answer = state.answer(args.p_host, state.lookups.length);

          return { abortSignal: () => Promise.resolve(answer) };
        },
      };
    },
  };
}

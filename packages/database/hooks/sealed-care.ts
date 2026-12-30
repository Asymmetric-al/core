"use client";

import {
  focusManager,
  onlineManager,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { ownApiFetch } from "@asym/database/own-api";
import {
  addedSealedCareFileSchema,
  addSealedCareFileSchema,
  emergencyReviewsSchema,
  sealedCareCaseIntakesSchema,
  sealedCareCaseSchema,
  sealedCareCasesSchema,
  sealedCareChangeSchema,
  sealedCareEntryReceiptSchema,
  sealedCareFilesSchema,
  sealedCareIntakeSchema,
  sealedCareIntakesSchema,
  sealedCareLogSchema,
  sealedCarePeopleSchema,
  sealedCareReceivingSchema,
  startedEmergencySchema,
  startedSealedCareFileSchema,
  startedSealedCaseSchema,
  startSealedCareFileSchema,
} from "@asym/database/sealed-care";

import { runDetached } from "../detached";
import {
  getDocumentScope,
  isDocumentScopeFixed,
  scopeRetirementSignal,
} from "../document-scope";
import type { DocumentScope } from "../document-scope";
import { parseJsonResponse } from "../http/parse-json-response";
import { readErrorStatus, useListLoadOptions } from "../load-failure";
import {
  getAdminSurfaceQueryKey,
  invalidateAdminSurfaceQuery,
  subscribeToAdminInvalidations,
} from "../query-keys";

import type {
  SealedCareIntakes,
  SealedCareRole,
} from "@asym/database/sealed-care";
import type {
  InfiniteData,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import type { z, ZodType } from "zod";

const CARE_API = "/api/admin/member-care";

const sealedKey = (...parts: string[]) => [
  ...getAdminSurfaceQueryKey("sealedCare"),
  ...parts,
];

async function read<T>(
  address: string,
  schema: ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const response = await ownApiFetch(`${CARE_API}/${address}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });

  return await parseJsonResponse(response, schema);
}

async function write<T>(
  method: "DELETE" | "PATCH" | "POST" | "PUT",
  address: string,
  schema: ZodType<T>,
  input?: Readonly<Record<string, string | number | boolean | null>>,
): Promise<T> {
  const response = await ownApiFetch(`${CARE_API}/${address}`, {
    method,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(input && { "Content-Type": "application/json" }),
    },
    ...(input && { body: JSON.stringify(input) }),
  });

  return await parseJsonResponse(response, schema);
}

const ACCESS_REFUSALS = new Set([401, 403, 404]);

export function isSealedCareRefused(error: Error | null): boolean {
  return (
    error !== null &&
    "status" in error &&
    ACCESS_REFUSALS.has(Number(error.status))
  );
}

const ALWAYS_ASK_AGAIN = {
  gcTime: 0,
  staleTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
} as const;

const caseKey = (caseId: string) => sealedKey("case", caseId);

function useSealedCareRead(key: QueryKey) {
  return { ...ALWAYS_ASK_AGAIN, ...useListLoadOptions(key, 2) };
}

function useSealedCasePartRead(caseId: string) {
  const { meta, ...options } = useSealedCareRead(caseKey(caseId));

  return { ...options, meta: { withdrawWithList: meta.withdrawOnRefusal } };
}

async function readCasePart<T>(
  client: QueryClient,
  caseId: string,
  part: string,
  schema: ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  try {
    return await read(`sealed-cases/${caseId}/${part}`, schema, signal);
  } catch (error) {
    if (error instanceof Error && isSealedCareRefused(error)) {
      runDetached(client.invalidateQueries({ queryKey: caseKey(caseId) }));
    }

    throw error;
  }
}

async function readCase(
  caseId: string,
  before: number | null,
  signal: AbortSignal,
) {
  const sealed = await read(
    `sealed-cases/${caseId}${before === null ? "" : `?before=${before}`}`,
    sealedCareCaseSchema,
    signal,
  );

  if (
    sealed.standing === "emergency" &&
    sealed.emergency !== null &&
    Date.parse(sealed.emergency.expires_at) <= Date.now()
  ) {
    throw Object.assign(new Error("Emergency access is over."), {
      status: 404,
    });
  }

  return sealed;
}

export function useSealedCareCases(personnelId: string) {
  const queryKey = sealedKey("worker", personnelId);

  return useQuery({
    ...useSealedCareRead(queryKey),
    queryKey,
    queryFn: ({ signal }) =>
      read(
        `directory/${personnelId}/sealed-cases`,
        sealedCareCasesSchema,
        signal,
      ),
  });
}

export function useSealedCareCase(caseId: string) {
  const queryKey = caseKey(caseId);

  return useInfiniteQuery({
    ...useSealedCareRead(queryKey),
    queryKey,
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) => readCase(caseId, pageParam, signal),
    getNextPageParam: (page) => page.next_before_no,
  });
}

export function useSealedCareLog(caseId: string) {
  return useInfiniteQuery({
    ...useSealedCasePartRead(caseId),
    queryKey: sealedKey("log", caseId),
    initialPageParam: "",
    queryFn: ({ client, pageParam, signal }) =>
      readCasePart(
        client,
        caseId,
        `log${pageParam}`,
        sealedCareLogSchema,
        signal,
      ),
    getNextPageParam: (page) => {
      const last = page.items.at(-1);

      return page.has_more && last
        ? `?${new URLSearchParams({ before: last.logged_at, id: last.id })}`
        : null;
    },
  });
}

export function useSealedCarePeople(caseId: string) {
  return useQuery({
    ...useSealedCasePartRead(caseId),
    queryKey: sealedKey("people", caseId),
    queryFn: ({ client, signal }) =>
      readCasePart(client, caseId, "people", sealedCarePeopleSchema, signal),
  });
}

const REVIEWS_KEY = sealedKey("reviews");
const REVIEWS_INTERVAL_MS = 60_000;
const REVIEWS_TIMEOUT_MS = 10_000;

async function readReviews(signal: AbortSignal) {
  const timeout = AbortSignal.timeout(REVIEWS_TIMEOUT_MS);

  try {
    return await read(
      "emergency-access/reviews",
      emergencyReviewsSchema,
      AbortSignal.any([signal, timeout]),
    );
  } catch (error) {
    if (
      timeout.aborted &&
      !signal.aborted &&
      readErrorStatus(error) === undefined
    ) {
      throw new TypeError("The reviews took too long to load.", {
        cause: error,
      });
    }

    throw error;
  }
}

const ACTIVE_REVIEWS = {
  queryKey: REVIEWS_KEY,
  exact: true,
  type: "active",
} as const;

const reviewReturns = new WeakMap<QueryClient, Set<() => void>>();

function beginReturnRead(queryClient: QueryClient) {
  for (const begin of reviewReturns.get(queryClient) ?? []) {
    begin();
  }
}

function resumeReviewRead(queryClient: QueryClient) {
  runDetached(
    queryClient.cancelQueries({ ...ACTIVE_REVIEWS, fetchStatus: "paused" }),
  );
  beginReturnRead(queryClient);
  runDetached(
    queryClient.refetchQueries(ACTIVE_REVIEWS, { cancelRefetch: false }),
  );
}

export function useEmergencyReviews({ polled }: { polled: boolean }) {
  const queryClient = useQueryClient();

  const [checking, setChecking] = useState(true);
  const [waitingForReturn, setWaitingForReturn] = useState(false);

  const query = useQuery({
    ...useSealedCareRead(REVIEWS_KEY),
    queryKey: REVIEWS_KEY,
    refetchOnReconnect: () => {
      beginReturnRead(queryClient);

      return true;
    },
    refetchOnWindowFocus: () => {
      beginReturnRead(queryClient);

      return "always";
    },
    refetchInterval: polled && REVIEWS_INTERVAL_MS,
    queryFn: ({ signal }) => readReviews(signal),
  });

  const isFetching = query.fetchStatus !== "idle";

  useEffect(() => {
    let deadline: ReturnType<typeof setTimeout> | undefined;

    const checkOnReturn = (active: boolean) => {
      if (!active) {
        return;
      }

      setWaitingForReturn(true);
      runDetached(queryClient.cancelQueries(ACTIVE_REVIEWS));

      if (deadline !== undefined) {
        return;
      }

      deadline = setTimeout(() => {
        deadline = undefined;

        if (onlineManager.isOnline()) {
          resumeReviewRead(queryClient);
        }
      }, REVIEWS_TIMEOUT_MS);
    };

    const begin = () => {
      clearTimeout(deadline);
      deadline = undefined;
      setWaitingForReturn(false);
      setChecking(true);
    };

    const listeners = reviewReturns.get(queryClient) ?? new Set<() => void>();
    listeners.add(begin);
    reviewReturns.set(queryClient, listeners);

    const stops = [
      focusManager.subscribe(checkOnReturn),
      onlineManager.subscribe(checkOnReturn),
      subscribeToAdminInvalidations(queryClient, (surface) => {
        if (surface !== "sealedCare") {
          return;
        }

        const reviews = queryClient.getQueryState(REVIEWS_KEY);

        if (reviews && reviews.fetchStatus !== "idle") {
          setChecking(true);
        }
      }),
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type !== "updated" ||
          event.query.queryHash !==
            queryClient.defaultQueryOptions({ queryKey: REVIEWS_KEY }).queryHash
        ) {
          return;
        }

        if (event.action.type === "invalidate") {
          setChecking(true);
        } else if (event.query.state.fetchStatus === "idle") {
          setChecking(false);
        }
      }),
    ];

    return () => {
      clearTimeout(deadline);
      listeners.delete(begin);

      for (const stop of stops) {
        stop();
      }

      setWaitingForReturn(false);
      setChecking(true);
    };
  }, [queryClient]);

  const { refetch: refetchQuery } = query;

  const refetch: typeof query.refetch = useCallback(
    (options) => {
      setChecking(true);

      return refetchQuery(options);
    },
    [refetchQuery],
  );

  return {
    data: query.data,
    error: query.error,
    isFetching: query.isFetching,
    isPending: query.isPending,
    refetch,
    isChecking: waitingForReturn || (isFetching && (!polled || checking)),
  };
}

export function useHasEmergencyReviews() {
  return useQuery({
    ...useSealedCareRead(REVIEWS_KEY),
    queryKey: [...REVIEWS_KEY, "waiting"],
    refetchInterval: REVIEWS_INTERVAL_MS,
    queryFn: async ({ signal }) => {
      const { reviews } = await readReviews(signal);

      return reviews.length > 0;
    },
  });
}

export function useSealedCareReceiving() {
  const queryKey = sealedKey("receiving");

  return useQuery({
    ...useSealedCareRead(queryKey),
    queryKey,
    queryFn: ({ signal }) =>
      read("receiving", sealedCareReceivingSchema, signal),
  });
}

const intakesKey = (closed: boolean) =>
  sealedKey("intakes", closed ? "closed" : "open");

function startAgainWhenReceivingChanged(
  client: QueryClient,
  { receives }: SealedCareIntakes,
) {
  const [first] =
    client.getQueryData<InfiniteData<SealedCareIntakes>>(intakesKey(false))
      ?.pages ?? [];

  if (first && first.receives !== receives) {
    runDetached(client.resetQueries({ queryKey: sealedKey("intakes") }));
  }
}

export function useSealedCareIntakes(closed: boolean) {
  const queryKey = intakesKey(closed);

  return useInfiniteQuery({
    ...useSealedCareRead(queryKey),
    queryKey,
    initialPageParam: "",
    queryFn: async ({ client, pageParam, signal }) => {
      const page = await read(
        `intakes?closed=${closed}${pageParam}`,
        sealedCareIntakesSchema,
        signal,
      );

      if (closed || pageParam !== "") {
        startAgainWhenReceivingChanged(client, page);
      }

      return page;
    },
    getNextPageParam: (page) => {
      const last = page.items.at(-1);

      return page.has_more && last
        ? `&${new URLSearchParams({ before: last.last_arrived_at, intake_id: last.id })}`
        : null;
    },
  });
}

export function useSealedCareIntake(intakeId: string) {
  const queryKey = sealedKey("intake", intakeId);

  return useInfiniteQuery({
    ...useSealedCareRead(queryKey),
    queryKey,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      read(`intakes/${intakeId}${pageParam}`, sealedCareIntakeSchema, signal),
    getNextPageParam: (page) =>
      page.next_before_no === null ? null : `?before=${page.next_before_no}`,
  });
}

export function useSealedCareCaseIntakes(caseId: string) {
  return useQuery({
    ...useSealedCasePartRead(caseId),
    queryKey: sealedKey("case-intakes", caseId),
    queryFn: ({ client, signal }) =>
      readCasePart(
        client,
        caseId,
        "intakes",
        sealedCareCaseIntakesSchema,
        signal,
      ),
  });
}

export function useSealedCareCaseFiles(caseId: string) {
  const queryClient = useQueryClient();

  const query = useInfiniteQuery({
    ...useSealedCasePartRead(caseId),
    queryKey: sealedKey("case-files", caseId),
    initialPageParam: "",
    queryFn: ({ client, pageParam, signal }) =>
      readCasePart(
        client,
        caseId,
        `files${pageParam}`,
        sealedCareFilesSchema,
        signal,
      ),
    getNextPageParam: (page) => {
      const last = page.items.at(-1);

      return page.has_more && last
        ? `?${new URLSearchParams({ before: last.added_at, id: last.id })}`
        : null;
    },
  });

  return {
    query,
    downloadOptions: {
      onSuccess() {
        runDetached(
          queryClient.invalidateQueries({ queryKey: sealedKey("log", caseId) }),
        );
      },
      onRefusal(status: number) {
        if (ACCESS_REFUSALS.has(status)) {
          runDetached(queryClient.resetQueries({ queryKey: caseKey(caseId) }));
        }
      },
    },
  };
}

export const sealedCareFileAddress = (fileId: string) =>
  `${CARE_API}/case-files/${fileId}`;

type SealedCareWrite<Input, Answer> = {
  isPending: boolean;
  mutateAsync: (input: Input) => Promise<Answer>;
};

function useSealedCareWrite<Input, Answer>(
  mutationFn: (input: Input) => Promise<Answer>,
): SealedCareWrite<Input, Answer> {
  const queryClient = useQueryClient();

  const { isPending, mutateAsync, reset } = useMutation({
    mutationFn,
    gcTime: 0,
    onSettled: () => invalidateAdminSurfaceQuery(queryClient, "sealedCare"),
  });

  return {
    isPending,
    mutateAsync: async (input: Input) => {
      try {
        return await mutateAsync(input);
      } finally {
        reset();
      }
    },
  };
}

function useSealedCareRequest<
  Input extends Readonly<Record<string, string | number | null>>,
  Answer,
>(
  address: string,
  schema: ZodType<Answer>,
): SealedCareWrite<Input, Answer> & { forget: () => void } {
  const unanswered = useRef<{ words: string; requestId: string } | null>(null);

  const request = useSealedCareWrite(async (input: Input) => {
    const words = JSON.stringify(input);

    const { requestId } =
      unanswered.current?.words === words
        ? unanswered.current
        : { requestId: crypto.randomUUID() };

    unanswered.current = { words, requestId };

    const answer = await write("POST", address, schema, {
      ...input,
      requestId,
    });

    unanswered.current = null;

    return answer;
  });

  return {
    ...request,
    forget: () => {
      unanswered.current = null;
    },
  };
}

export function useStartSealedCase(personnelId: string) {
  return useSealedCareRequest<
    { purpose: string },
    z.infer<typeof startedSealedCaseSchema>
  >(`directory/${personnelId}/sealed-cases`, startedSealedCaseSchema);
}

export function useStartCaseFromIntake(intakeId: string) {
  return useSealedCareRequest<
    { personnelId: string; purpose: string },
    z.infer<typeof startedSealedCaseSchema>
  >(`intakes/${intakeId}/case`, startedSealedCaseSchema);
}

export function useSetSealedCareIntakeClosed(intakeId: string) {
  return useSealedCareWrite((closed: boolean) =>
    write("PATCH", `intakes/${intakeId}`, sealedCareChangeSchema, { closed }),
  );
}

export function useSetSealedCareReceiver() {
  return useSealedCareWrite((input: { userId: string; receives: boolean }) =>
    write("PUT", "receiving", sealedCareChangeSchema, input),
  );
}

export function useStartEmergencyAccess(personnelId: string) {
  return useSealedCareRequest<
    { reason: string },
    z.infer<typeof startedEmergencySchema>
  >(`directory/${personnelId}/emergency-access`, startedEmergencySchema);
}

export function useEndEmergencyAccess() {
  return useSealedCareWrite((emergencyId: string) =>
    write("DELETE", `emergency-access/${emergencyId}`, sealedCareChangeSchema),
  );
}

export function useReviewEmergencyAccess(reviewId: string) {
  const queryClient = useQueryClient();

  const save = useSealedCareWrite(
    (review: { note: string } | { note: string; sawTakeOver: boolean }) =>
      write(
        "POST",
        `emergency-access/reviews/${reviewId}`,
        sealedCareChangeSchema,
        review,
      ),
  );

  return {
    ...save,
    newest: () =>
      queryClient
        .getQueryData<z.infer<typeof emergencyReviewsSchema>>(REVIEWS_KEY)
        ?.reviews.find(({ id }) => id === reviewId),
  };
}

export function useAddSealedCareEntry(caseId: string) {
  return useSealedCareRequest<
    { content: string; correctsNo: number | null },
    z.infer<typeof sealedCareEntryReceiptSchema>
  >(`sealed-cases/${caseId}/entries`, sealedCareEntryReceiptSchema);
}

const FILE_NOT_SENT =
  "The file wasn’t uploaded, so nothing was added. Try again.";

const UPLOAD_IS_OVER = new Set([404, 409, 422]);

const unansweredByDocument = new WeakMap<DocumentScope, Map<string, string>>();

function currentFileScope() {
  const scope = getDocumentScope();

  if (!scope && isDocumentScopeFixed()) {
    throw Object.assign(
      new Error("You left this organization, so nothing was added here."),
      { status: 409 },
    );
  }

  return scope;
}

function unansweredUploads(local: Map<string, string>) {
  const scope = currentFileScope();

  if (!scope) {
    return local;
  }

  const uploads = unansweredByDocument.get(scope) ?? new Map<string, string>();
  unansweredByDocument.set(scope, uploads);

  return uploads;
}

const fileNotSent = () =>
  Object.assign(new Error(FILE_NOT_SENT), { status: 409 });

async function prepareSealedCareFile(caseId: string, file: File) {
  try {
    const bytes = await file.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

    const identity = new TextEncoder().encode(
      JSON.stringify([caseId, file.name, file.type, ...digest]),
    );

    const key = new Uint8Array(await crypto.subtle.digest("SHA-256", identity));

    return { bytes, key: key.join(",") };
  } catch {
    throw fileNotSent();
  }
}

async function startSealedCareFile(contentType: string, byteSize: number) {
  try {
    return await write("POST", "case-files", startedSealedCareFileSchema, {
      contentType,
      byteSize,
    });
  } catch (error) {
    const status = readErrorStatus(error);

    if (status !== undefined && status < 500) {
      throw error;
    }

    throw fileNotSent();
  }
}

async function uploadSealedCareFile(
  contentType: string,
  bytes: ArrayBuffer,
): Promise<string> {
  const { fileId, uploadUrl } = await startSealedCareFile(
    contentType,
    bytes.byteLength,
  );

  currentFileScope();

  const stored = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
    signal: scopeRetirementSignal,
  }).catch(() => null);

  if (!stored?.ok) {
    throw fileNotSent();
  }

  return fileId;
}

export function useAddSealedCareFile(caseId: string) {
  const local = useRef(new Map<string, string>());

  const add = useSealedCareWrite(async (file: File) => {
    const { bytes, key } = await prepareSealedCareFile(caseId, file);
    const unanswered = unansweredUploads(local.current);

    const fileId =
      unanswered.get(key) ?? (await uploadSealedCareFile(file.type, bytes));

    currentFileScope();
    unanswered.set(key, fileId);

    try {
      const added = await write(
        "POST",
        `sealed-cases/${caseId}/files`,
        addedSealedCareFileSchema,
        { fileId, fileName: file.name },
      );

      unanswered.delete(key);

      return added;
    } catch (error) {
      if (
        error instanceof Error &&
        "status" in error &&
        !("code" in error && error.code === "file_uploads_closed") &&
        UPLOAD_IS_OVER.has(Number(error.status))
      ) {
        unanswered.delete(key);
      }

      throw error;
    }
  });

  return {
    isPending: add.isPending,
    async mutateAsync(file: File) {
      if (!onlineManager.isOnline()) {
        throw Object.assign(
          new Error("Check your connection and try again with the same file."),
          { status: 409 },
        );
      }

      return await add.mutateAsync(file);
    },
  };
}

export function sealedCareFileProblem(file: File): string | null {
  const checks = [
    addSealedCareFileSchema.shape.fileName.safeParse(file.name),
    startSealedCareFileSchema.safeParse({
      contentType: file.type,
      byteSize: file.size,
    }),
  ];

  const failed = checks.find((check) => !check.success);

  return failed?.error?.issues[0]?.message ?? null;
}

export function useSetSealedCarePerson(caseId: string) {
  return useSealedCareWrite(
    (input: { userId: string; careRole: SealedCareRole | null }) =>
      write(
        "PUT",
        `sealed-cases/${caseId}/people`,
        sealedCareChangeSchema,
        input,
      ),
  );
}

export function useSetSealedCaseClosed(caseId: string) {
  return useSealedCareWrite((closed: boolean) =>
    write("PATCH", `sealed-cases/${caseId}`, sealedCareChangeSchema, {
      closed,
    }),
  );
}

export function useTakeOverSealedCase() {
  return useSealedCareWrite((sealedCaseId: string) =>
    write(
      "POST",
      `sealed-cases/${sealedCaseId}/take-over`,
      sealedCareChangeSchema,
    ),
  );
}

export function useSealedCareAccessOver(caseId?: string) {
  const queryClient = useQueryClient();

  return useCallback(async () => {
    if (caseId !== undefined) {
      await queryClient.resetQueries({ queryKey: caseKey(caseId) });
    }

    await invalidateAdminSurfaceQuery(queryClient, "sealedCare");
  }, [caseId, queryClient]);
}

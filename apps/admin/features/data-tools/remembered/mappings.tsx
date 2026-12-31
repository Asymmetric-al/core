"use client";

import {
  DATA_TOOLS_WORDS,
  MAPPING_WORDS,
} from "@asym/api/admin/imports-migration/data-tools-words";
import { DEFAULT_PAGE_SIZE } from "@asym/api/admin/imports-migration/import-list-answer";
import {
  mappingGone,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { MAPPING_NAME_LIMIT } from "@asym/api/admin/imports-migration/mapping-answers";
import type { MappingsAnswer } from "@asym/api/admin/imports-migration/mapping-answers";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { flushSync } from "react-dom";

import { isOutOfDate, refusalOf } from "../import-page/import-api";
import { Notice, Problem, TryAgain } from "../import-page/parts";
import { isWithdrawn } from "../import-page/polling";
import { EditMapping } from "./edit-mapping";
import { LOAD_ERROR, readMappings } from "./mapping-api";
import { MappingRows } from "./mapping-rows";
import type { Edit } from "./mapping-rows";

import { runDetached } from "@/lib/detached";

const isGone = (
  { target }: Edit,
  { mappings, total }: MappingsAnswer,
): boolean => {
  const editable = mappings.flatMap(({ edit }) => edit?.mappingId ?? []);

  return editable.length === total && !editable.includes(target.mappingId);
};

function newestOf(edit: Edit, answer: MappingsAnswer | undefined): Edit {
  const row = answer?.mappings.find(
    (each) => each.edit?.mappingId === edit.target.mappingId,
  );

  return row?.edit
    ? { ...edit, name: row.name ?? edit.name, target: row.edit }
    : edit;
}

export function Mappings({ hidden }: { hidden: boolean }) {
  const announce = useStatusAnnouncer();
  const id = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  const [find, setFind] = useState("");

  const [wanted, setWanted] = useState({
    page: 1,
    size: DEFAULT_PAGE_SIZE,
    search: "",
    revision: 0,
  });

  const [edit, setEdit] = useState<Edit>();
  const [gone, setGone] = useState<string>();
  const { page, size, search, revision } = wanted;

  const readPage = async ({ signal }: { signal: AbortSignal }) =>
    await readMappings(page, size, search, signal);

  const list = useQuery({
    queryKey: [
      "data-tools",
      "remembered-mappings",
      hidden,
      id,
      page,
      size,
      revision,
    ],
    queryFn: readPage,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const { data } = list;
  const withdrawn = isWithdrawn(list.error);

  if (edit && withdrawn) {
    setEdit(undefined);
  }

  if (edit && data && search === "" && isGone(edit, data)) {
    setGone(edit.name);
    setEdit(undefined);
  }

  useEffect(() => {
    if (gone !== undefined && document.activeElement === document.body) {
      summary.current?.focus();
    }
  }, [gone]);

  const count = data?.total;

  useEffect(() => {
    if (count !== undefined) {
      announce(
        count === 1 ? "1 mapping" : `${count.toLocaleString("en-US")} mappings`,
      );
    }
  }, [count, announce]);

  const filter = (text: string) => {
    setGone(undefined);
    setFind(text);
    setWanted({ page: 1, size, search: text.trim(), revision: revision + 1 });
  };

  const openEdit = useCallback((asked: Edit) => {
    setGone(undefined);
    setEdit(asked);
  }, []);

  const close = (saved: boolean) => {
    if (saved && edit) {
      announce(
        edit.activity === "deleted"
          ? MAPPING_WORDS.removed
          : MAPPING_WORDS.renamed,
      );
      setWanted({ ...wanted, revision: revision + 1 });
      summary.current?.focus();
      setEdit(undefined);
    } else {
      flushSync(() => setEdit(undefined));
      (edit?.trigger.isConnected ? edit.trigger : summary.current)?.focus();
    }
  };

  const onRefused = async (error: Error) => {
    const isMissing = refusalOf(error)?.code === "mapping_not_found";

    if (isMissing) {
      setGone(edit?.name);
      setEdit(undefined);
    }

    if (isMissing || isOutOfDate(error) || isWithdrawn(error)) {
      const { data: newest } = await list.refetch();
      setEdit((before) => before && newestOf(before, newest));
    }
  };

  if (withdrawn) {
    return (
      <Problem error={list.error} otherwise={LOAD_ERROR}>
        <TryAgain query={list} />
      </Problem>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p ref={summary} tabIndex={-1} className="text-sm text-muted-foreground">
        {data?.any === false
          ? DATA_TOOLS_WORDS.rememberedMappingsEmpty
          : MAPPING_WORDS.help}
      </p>
      {gone === undefined ? null : (
        <Notice title={mappingGone(gone)} nextStep={PAGE_WORDS.showsLatest} />
      )}
      {edit && !hidden ? (
        <EditMapping
          key={edit.target.mappingId}
          edit={edit}
          isRefreshed={list.isSuccess && !list.isFetching}
          close={close}
          onRefused={(error) => {
            runDetached(onRefused(error));
          }}
        />
      ) : null}
      <Problem error={list.error} otherwise={LOAD_ERROR}>
        <TryAgain
          query={{
            refetch: async () => {
              summary.current?.focus();
              await list.refetch();
            },
          }}
        />
      </Problem>
      {!hidden && (data?.any || search) && !edit ? (
        <form
          role="search"
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            filter(find);
          }}
        >
          <div className="flex w-full max-w-sm flex-col gap-2">
            <Label htmlFor={id}>{MAPPING_WORDS.find}</Label>
            <Input
              type="search"
              id={id}
              value={find}
              autoComplete="off"
              maxLength={MAPPING_NAME_LIMIT}
              placeholder={MAPPING_WORDS.placeholder}
              onChange={(event) => setFind(event.target.value)}
            />
          </div>
          <Button type="submit" variant="outline">
            {MAPPING_WORDS.search}
          </Button>
          {search ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                summary.current?.focus();
                filter("");
              }}
            >
              {MAPPING_WORDS.clear}
            </Button>
          ) : null}
        </form>
      ) : null}
      {list.isPending ? (
        <div role="status">
          <span className="sr-only">{MAPPING_WORDS.loading}</span>
          <Skeleton className="h-32 w-full" />
        </div>
      ) : null}
      {data && data.total === 0 ? (
        <p role="status">
          {data.any ? MAPPING_WORDS.none : MAPPING_WORDS.empty}
        </p>
      ) : null}
      {data && data.total > 0 ? (
        <div inert={edit !== undefined}>
          <MappingRows
            answer={data}
            open={openEdit}
            turn={(next, limit) => {
              summary.current?.focus();
              setGone(undefined);
              setWanted({ ...wanted, page: next, size: limit });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

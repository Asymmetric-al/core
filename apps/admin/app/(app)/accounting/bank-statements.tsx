"use client";

import type {
  BankAccount,
  BankStatement,
} from "@asym/api/admin/accounting/bank-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useId, useState } from "react";

import { runDetached } from "../_lib/route-guards";
import { statementFilePath } from "./bank-api";
import {
  FILES_NOT_SCANNED,
  STATEMENT_STANDINGS,
  accountName,
  counted,
  rowsInWords,
} from "./bank-words";
import { Day, Moment, useDayName } from "./moment";

const FIRST_SHOWN = 5;

const DOWNLOAD_FAILURES = {
  403: "Your active assignment can’t open this file. Ask an administrator of this organization.",
};

function StatementItem({
  statement,
  account,
  canManage,
  onReplace,
  onWithdraw,
}: {
  statement: BankStatement;
  account: BankAccount | undefined;
  canManage: boolean;
  onReplace: (() => void) | null;
  onWithdraw: (() => void) | null;
}) {
  const dayName = useDayName();
  const { download, buttonProps } = useOwnApiDownload();
  const { standing, alreadyCount, changedCount, leftOutCount } = statement;
  const name = `the statement of ${dayName(statement.firstDate)} to ${dayName(statement.lastDate)}`;

  const counts = [
    counted(statement.rowCount),
    `${statement.newCount.toLocaleString("en-US")} new`,
    changedCount > 0 ? `${changedCount.toLocaleString("en-US")} changed` : null,
    alreadyCount > 0
      ? `${alreadyCount.toLocaleString("en-US")} counted as already imported`
      : null,
  ].filter((part) => part !== null);

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2">
          <span className="font-medium">
            <Day on={statement.firstDate} /> to <Day on={statement.lastDate} />
          </span>
          {standing === "live" ? null : (
            <Badge variant="secondary">{STATEMENT_STANDINGS[standing]}</Badge>
          )}
        </div>
        {canManage ? (
          <span className="flex flex-wrap gap-2">
            {onReplace ? (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Replace ${name}`}
                onClick={onReplace}
              >
                Replace
              </Button>
            ) : null}
            {onWithdraw ? (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Withdraw ${name}`}
                onClick={onWithdraw}
              >
                Withdraw
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Download file of ${name}`}
              onClick={() =>
                runDetached(
                  download(statementFilePath(statement.fileId), {
                    fileName: "bank-statement.csv",
                    failures: DOWNLOAD_FAILURES,
                  }),
                )
              }
              {...buttonProps}
            >
              Download file
            </Button>
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-0.5 text-muted-foreground">
        {account ? (
          <p className="wrap-anywhere">{accountName(account)}</p>
        ) : null}
        <p>{counts.join(", ")}</p>
        {leftOutCount > 0 ? (
          <p>
            {counted(leftOutCount)} left out because the amount is zero:{" "}
            {rowsInWords(statement.leftOutRanges, leftOutCount)}
          </p>
        ) : null}
        <p className="wrap-anywhere">
          Imported <Moment at={statement.importedAt} />
          {statement.importedByName ? ` by ${statement.importedByName}` : null}
        </p>
        {statement.withdrawalReason ? (
          <p className="wrap-anywhere">
            Why it was withdrawn: {statement.withdrawalReason}
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function Statements({
  statements,
  accounts,
  canManage,
  changeable,
  filesCanBeAdded,
  onReplace,
  onWithdraw,
}: {
  statements: readonly BankStatement[];
  accounts: readonly BankAccount[];
  canManage: boolean;
  changeable: boolean;
  filesCanBeAdded: boolean;
  onReplace: (statement: BankStatement) => void;
  onWithdraw: (statement: BankStatement) => void;
}) {
  const headingId = useId();
  const [all, setAll] = useState(false);
  const shown = all ? statements : statements.slice(0, FIRST_SHOWN);

  if (statements.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h3 id={headingId} className="text-sm font-medium">
        Statements
      </h3>
      {canManage ? (
        <p className="text-sm text-muted-foreground">{FILES_NOT_SCANNED}</p>
      ) : null}
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {shown.map((statement) => {
          const offered = changeable && statement.standing === "live";

          return (
            <StatementItem
              key={statement.statementId}
              statement={statement}
              account={accounts.find(
                (one) => one.bankAccountId === statement.bankAccountId,
              )}
              canManage={canManage}
              onReplace={
                offered && filesCanBeAdded ? () => onReplace(statement) : null
              }
              onWithdraw={offered ? () => onWithdraw(statement) : null}
            />
          );
        })}
      </ul>
      {statements.length > FIRST_SHOWN ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          aria-expanded={all}
          onClick={() => setAll((now) => !now)}
        >
          {all
            ? "Show fewer statements"
            : `Show all ${statements.length.toLocaleString("en-US")} statements`}
        </Button>
      ) : null}
    </section>
  );
}

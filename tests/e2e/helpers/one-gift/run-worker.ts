import { InngestTestEngine } from "@inngest/test";

import { mailSchedule } from "../../../../packages/api/src/workflows/functions/mail-schedule";
import { moneySchedule } from "../../../../packages/api/src/workflows/functions/money-schedule";
import { receiptFileSchedule } from "../../../../packages/api/src/workflows/functions/receipt-file-schedule";

const WORKERS = {
  mail: mailSchedule,
  money: moneySchedule,
  receipts: receiptFileSchedule,
};

const [name = ""] = process.argv.slice(2);
const worker = Object.entries(WORKERS).find(([key]) => key === name)?.[1];

if (!worker) {
  throw new Error(`There is no worker "${name}".`);
}

const run = await new InngestTestEngine({ function: worker }).execute();

if (run.error !== undefined) {
  throw new Error(`The ${name} worker failed.`, { cause: run.error });
}

console.log(JSON.stringify(run.result));

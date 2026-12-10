import type { Operation } from "./domain";
import { createUuidV4 } from "../utils/uuid";

export type Recurrence = "none" | "monthly";

export interface Payable {
  id: string;
  description: string;
  amountCents: number;
  category: string;
  dueDate: string;
  notes: string;
  recurrence: Recurrence;
  status: "pending" | "paid";
  paidAt?: string;
  operationId?: string;
  walletId?: string;
}

export interface Receivable {
  id: string;
  description: string;
  amountCents: number;
  category: string;
  expectedDate: string;
  notes: string;
  recurrence: Recurrence;
  status: "pending" | "received";
  receivedAt?: string;
  operationId?: string;
  walletId?: string;
}

export interface FinancialGoal {
  id: string;
  name: string;
  targetCents: number;
  deadline?: string;
  createdAt: string;
}

export interface Safe {
  id: string;
  name: string;
  objective: string;
  walletId: string;
  goalId?: string;
  createdAt: string;
}

export interface Budget {
  id: string;
  category: string;
  period: string;
  limitCents: number;
}

export interface RicPlanningData {
  payables: Payable[];
  receivables: Receivable[];
  goals: FinancialGoal[];
  safes: Safe[];
  budgets: Budget[];
}

export const EMPTY_PLANNING_DATA: RicPlanningData = {
  payables: [],
  receivables: [],
  goals: [],
  safes: [],
  budgets: [],
};

export const MAX_PLANNING_RECORDS = 100_000;

export function validateRicPlanningData(
  value: unknown,
): asserts value is RicPlanningData {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "payables",
      "receivables",
      "goals",
      "safes",
      "budgets",
    ])
  ) {
    throw new Error("Dados de planejamento inválidos.");
  }

  for (const key of [
    "payables",
    "receivables",
    "goals",
    "safes",
    "budgets",
  ] as const) {
    if (
      !Array.isArray(value[key]) ||
      value[key].length > MAX_PLANNING_RECORDS
    ) {
      throw new Error(`Lista ${key} inválida.`);
    }

    const ids = new Set<string>();

    for (const item of value[key]) {
      if (
        !isRecord(item) ||
        typeof item.id !== "string" ||
        !item.id.trim() ||
        item.id.length > 128 ||
        ids.has(item.id)
      ) {
        throw new Error(`Registro inválido ou duplicado em ${key}.`);
      }

      ids.add(item.id);
      validatePlanningRecord(key, item);
    }
  }
}

export function nextMonthlyOccurrence(value: string): string {
  if (!isDateOnly(value))
    throw new Error("A data da recorrência mensal é inválida.");

  const [year = 0, month = 1, day = 1] = value.split("-").map(Number);
  const first = new Date(Date.UTC(year, month, 1));
  const nextYear = first.getUTCFullYear();
  const nextMonth = first.getUTCMonth();
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();

  return `${nextYear}-${String(nextMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

export function settlePayableRecord(
  data: RicPlanningData,
  item: Payable,
  walletId: string,
  operationId: string,
  paidAt: string,
): RicPlanningData {
  if (
    item.status !== "pending" ||
    !walletId.trim() ||
    !operationId.trim() ||
    !isIsoDateTime(paidAt)
  ) {
    throw new Error("Baixa de conta a pagar inválida.");
  }

  const paid: Payable = {
    ...item,
    status: "paid",
    paidAt,
    operationId,
    walletId,
  };

  const next =
    item.recurrence === "monthly"
      ? {
          ...item,
          id: createUuidV4(),
          dueDate: nextMonthlyOccurrence(item.dueDate),
          status: "pending" as const,
        }
      : undefined;

  return {
    ...data,
    payables: data.payables.flatMap((current) =>
      current.id === item.id ? (next ? [paid, next] : [paid]) : [current],
    ),
  };
}

export function settleReceivableRecord(
  data: RicPlanningData,
  item: Receivable,
  walletId: string,
  operationId: string,
  receivedAt: string,
): RicPlanningData {
  if (
    item.status !== "pending" ||
    !walletId.trim() ||
    !operationId.trim() ||
    !isIsoDateTime(receivedAt)
  ) {
    throw new Error("Baixa de conta a receber inválida.");
  }

  const received: Receivable = {
    ...item,
    status: "received",
    receivedAt,
    operationId,
    walletId,
  };

  const next =
    item.recurrence === "monthly"
      ? {
          ...item,
          id: createUuidV4(),
          expectedDate: nextMonthlyOccurrence(item.expectedDate),
          status: "pending" as const,
        }
      : undefined;

  return {
    ...data,
    receivables: data.receivables.flatMap((current) =>
      current.id === item.id
        ? next
          ? [received, next]
          : [received]
        : [current],
    ),
  };
}

export function calculateCategorySpend(
  operations: readonly Operation[],
  category: string,
  period: string,
): number {
  const byId = new Map(
    operations.map((operation) => [operation.id, operation]),
  );
  let amount = 0;

  for (const operation of operations) {
    const effectiveDate = operation.effectiveAt ?? operation.createdAt;

    if (effectiveDate.slice(0, 7) !== period) continue;

    if (
      operation.type === "expense" &&
      operation.details?.category === category
    ) {
      amount +=
        operation.entries.find(
          (entry) => entry.accountId === "expenses" && entry.side === "debit",
        )?.amountCents ?? 0;
    } else if (operation.type === "reversal") {
      const original = byId.get(operation.reversesOperationId ?? "");

      if (
        original?.type === "expense" &&
        original.details?.category === category
      ) {
        amount -=
          operation.entries.find(
            (entry) =>
              entry.accountId === "expenses" && entry.side === "credit",
          )?.amountCents ?? 0;
      }
    }
  }

  return Math.max(0, amount);
}

function validatePlanningRecord(
  kind: keyof RicPlanningData,
  item: Record<string, unknown>,
): void {
  if (kind === "payables" || kind === "receivables") {
    const isPayable = kind === "payables";

    const allowed = isPayable
      ? [
          "id",
          "description",
          "amountCents",
          "category",
          "dueDate",
          "notes",
          "recurrence",
          "status",
          "paidAt",
          "operationId",
          "walletId",
        ]
      : [
          "id",
          "description",
          "amountCents",
          "category",
          "expectedDate",
          "notes",
          "recurrence",
          "status",
          "receivedAt",
          "operationId",
          "walletId",
        ];

    const required = allowed.filter(
      (key) =>
        !["paidAt", "operationId", "walletId", "receivedAt"].includes(key),
    );

    if (
      !hasExactKeys(item, allowed, required) ||
      !textLimit(item.description, 120) ||
      !textLimit(item.category, 80) ||
      !textLimit(item.notes, 1000, true) ||
      !positiveCents(item.amountCents) ||
      !isDateOnly(item[isPayable ? "dueDate" : "expectedDate"]) ||
      !["none", "monthly"].includes(String(item.recurrence)) ||
      !(isPayable ? ["pending", "paid"] : ["pending", "received"]).includes(
        String(item.status),
      )
    ) {
      throw new Error("Conta prevista inválida.");
    }

    const settled = item.status !== "pending";
    const settlementField = isPayable ? "paidAt" : "receivedAt";

    const hasSettlementData =
      item[settlementField] !== undefined ||
      item.operationId !== undefined ||
      item.walletId !== undefined;

    if (
      settled
        ? !(
            typeof item[settlementField] === "string" &&
            isIsoDateTime(item[settlementField]) &&
            text(item.operationId) &&
            text(item.walletId)
          )
        : hasSettlementData
    ) {
      throw new Error("Baixa da conta prevista inválida.");
    }

    return;
  }

  if (kind === "goals") {
    if (
      !hasExactKeys(
        item,
        ["id", "name", "targetCents", "createdAt", "deadline"],
        ["id", "name", "targetCents", "createdAt"],
      ) ||
      !textLimit(item.name, 100) ||
      !positiveCents(item.targetCents) ||
      !isIsoDateTime(item.createdAt) ||
      (item.deadline !== undefined && !isDateOnly(item.deadline))
    ) {
      throw new Error("Meta financeira inválida.");
    }

    return;
  }

  if (kind === "safes") {
    if (
      !hasExactKeys(
        item,
        ["id", "name", "objective", "walletId", "createdAt", "goalId"],
        ["id", "name", "objective", "walletId", "createdAt"],
      ) ||
      !textLimit(item.name, 80) ||
      !textLimit(item.objective, 160) ||
      !textLimit(item.walletId, 128) ||
      !isIsoDateTime(item.createdAt) ||
      (item.goalId !== undefined && !textLimit(item.goalId, 128))
    ) {
      throw new Error("Cofre inválido.");
    }

    return;
  }

  if (
    !hasExactKeys(item, ["id", "category", "period", "limitCents"]) ||
    !textLimit(item.category, 80) ||
    typeof item.period !== "string" ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(item.period) ||
    !positiveCents(item.limitCents)
  ) {
    throw new Error("Orçamento inválido.");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  allowed: string[],
  required = allowed,
): boolean {
  return (
    Object.keys(value).every((key) => allowed.includes(key)) &&
    required.every((key) => key in value)
  );
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function textLimit(
  value: unknown,
  maxLength: number,
  allowBlank = false,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxLength &&
    (allowBlank || value.trim().length > 0)
  );
}

function positiveCents(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;

  const parsed = new Date(`${value}T00:00:00.000Z`);

  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;

  const timestamp = Date.parse(value);

  return (
    Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value
  );
}

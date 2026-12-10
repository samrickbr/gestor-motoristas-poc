import { createOperation, reconstructBalances, type Operation } from "./domain";
import {
  createLedgerRepository,
  type LedgerRepository,
  type Wallet,
} from "./storage/ledgerRepository";
import { createUuidV4 } from "../utils/uuid";
import type { Safe } from "./planning";

export const ricRepository: LedgerRepository = createLedgerRepository();

export const DEFAULT_WALLETS: readonly { id: string; name: string }[] = [
  { id: "wallet-cash", name: "Dinheiro" },
  { id: "wallet-bb", name: "Banco do Brasil" },
  { id: "wallet-nubank", name: "Nubank" },
  { id: "wallet-other", name: "Outras" },
];

export interface EffectiveDateInput {
  effectiveAt?: string;
  /**
   * Compatibilidade temporária com chamadas antigas.
   * Quando informado sem effectiveAt, é interpretado como data efetiva.
   */
  createdAt?: string;
}

function resolveEffectiveAt(input: EffectiveDateInput): string {
  const effectiveAt =
    input.effectiveAt ?? input.createdAt ?? new Date().toISOString();

  if (!effectiveAt.trim() || !Number.isFinite(Date.parse(effectiveAt))) {
    throw new Error("Informe uma data efetiva válida para a operação.");
  }

  return effectiveAt;
}

export function parseBrlToCents(input: string): number {
  return parseBrlAmount(input, false);
}

export function parseBrlBalanceCents(input: string): number {
  return parseBrlAmount(input, true);
}

function parseBrlAmount(input: string, allowZero: boolean): number {
  const normalized = input.trim().replace(/\s/g, "").replace(/^R\$/, "");
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(normalized)) {
    throw new Error("Informe um valor em reais, por exemplo 125,50.");
  }

  const [reaisText = "", centsText = ""] = normalized.split(",");
  const reais = Number(reaisText.replaceAll(".", ""));
  const cents = Number(centsText.padEnd(2, "0") || "0");
  const total = reais * 100 + cents;

  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    (!allowZero && total === 0)
  ) {
    throw new Error(
      allowZero
        ? "O saldo informado está fora do limite seguro."
        : "O valor deve ser positivo e estar dentro do limite seguro.",
    );
  }

  return total;
}

export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents))
    throw new Error("Valor monetário inválido.");

  const sign = cents < 0 ? "−" : "";
  const absolute = Math.abs(cents);

  return `${sign}R$ ${Math.floor(absolute / 100).toLocaleString("pt-BR")},${String(absolute % 100).padStart(2, "0")}`;
}

export function localDateTimeValue(date = new Date()): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function isoFromLocalDateTime(value: string): string {
  const date = new Date(value);

  if (!value || Number.isNaN(date.getTime())) {
    throw new Error("Informe uma data e hora válidas.");
  }

  return date.toISOString();
}

export async function ensureDefaultWallets(
  repository: LedgerRepository,
): Promise<Wallet[]> {
  const current = await repository.getWallets();
  const existingIds = new Set(current.map((wallet) => wallet.id));
  const now = new Date().toISOString();

  for (const item of DEFAULT_WALLETS) {
    if (existingIds.has(item.id)) continue;

    await repository.saveWallet({
      ...item,
      identifier: "",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  return repository.getWallets();
}

export function createWallet(
  name: string,
  identifier: string,
  openingCents: number,
  dateInput: string | EffectiveDateInput,
): { wallet: Wallet; opening?: Operation } {
  const trimmedName = name.trim();

  if (!trimmedName) throw new Error("Informe o nome da carteira.");
  if (!Number.isSafeInteger(openingCents) || openingCents < 0) {
    throw new Error("Saldo inicial inválido.");
  }

  const dateOptions =
    typeof dateInput === "string" ? { effectiveAt: dateInput } : dateInput;

  const effectiveAt = resolveEffectiveAt(dateOptions);
  const now = new Date().toISOString();
  const id = createUuidV4();

  const wallet: Wallet = {
    id,
    name: trimmedName,
    identifier: identifier.trim(),
    active: true,
    createdAt: now,
    updatedAt: now,
  };

  if (openingCents === 0) return { wallet };

  return {
    wallet,
    opening: makeOperation(
      "opening",
      effectiveAt,
      `Abertura de saldo · ${trimmedName}`,
      [
        {
          accountId: walletAccount(id),
          side: "debit",
          amountCents: openingCents,
          currency: "BRL",
        },
        {
          accountId: "opening-equity",
          side: "credit",
          amountCents: openingCents,
          currency: "BRL",
        },
      ],
    ),
  };
}

export function createMovement(input: {
  type: "revenue" | "expense";
  amountCents: number;
  walletId: string;
  description: string;
  effectiveAt?: string;
  createdAt?: string;
  category: string;
  subcategory?: string;
  notes?: string;
}): Operation {
  const walletId = walletAccount(input.walletId);
  const counterpart = input.type === "revenue" ? "income" : "expenses";

  const entries =
    input.type === "revenue"
      ? [
          {
            accountId: walletId,
            side: "debit" as const,
            amountCents: input.amountCents,
            currency: "BRL",
          },
          {
            accountId: counterpart,
            side: "credit" as const,
            amountCents: input.amountCents,
            currency: "BRL",
          },
        ]
      : [
          {
            accountId: counterpart,
            side: "debit" as const,
            amountCents: input.amountCents,
            currency: "BRL",
          },
          {
            accountId: walletId,
            side: "credit" as const,
            amountCents: input.amountCents,
            currency: "BRL",
          },
        ];

  return makeOperation(
    input.type,
    resolveEffectiveAt(input),
    input.description ||
      input.category ||
      (input.type === "revenue" ? "Receita" : "Despesa"),
    entries,
    {
      ...(input.category.trim() ? { category: input.category.trim() } : {}),
      ...(input.subcategory ? { subcategory: input.subcategory } : {}),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    },
  );
}

export function createTransfer(input: {
  fromWalletId: string;
  toWalletId: string;
  amountCents: number;
  description: string;
  effectiveAt?: string;
  createdAt?: string;
  wallets: readonly Wallet[];
  entries: Awaited<ReturnType<LedgerRepository["getEntries"]>>;
}): Operation {
  if (input.fromWalletId === input.toWalletId) {
    throw new Error("Escolha carteiras diferentes para a transferência.");
  }

  const from = input.wallets.find(
    (wallet) => wallet.id === input.fromWalletId && wallet.active,
  );
  const to = input.wallets.find(
    (wallet) => wallet.id === input.toWalletId && wallet.active,
  );

  if (!from || !to) throw new Error("As duas carteiras precisam estar ativas.");

  const free =
    reconstructBalances(input.entries).find(
      (item) =>
        item.accountId === walletAccount(from.id) && item.currency === "BRL",
    )?.amountCents ?? 0;

  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error("O valor deve ser positivo.");
  }

  if (input.amountCents > free) {
    throw new Error("Saldo livre insuficiente na carteira de origem.");
  }

  return makeOperation(
    "transfer",
    resolveEffectiveAt(input),
    input.description || `Transferência · ${from.name} → ${to.name}`,
    [
      {
        accountId: walletAccount(from.id),
        side: "credit",
        amountCents: input.amountCents,
        currency: "BRL",
      },
      {
        accountId: walletAccount(to.id),
        side: "debit",
        amountCents: input.amountCents,
        currency: "BRL",
      },
    ],
  );
}

export function createReserveOperation(input: {
  type: "reserve" | "release";
  walletId: string;
  amountCents: number;
  description?: string;
  effectiveAt?: string;
  createdAt?: string;
  wallets: readonly Wallet[];
  entries: Awaited<ReturnType<LedgerRepository["getEntries"]>>;
}): Operation {
  const wallet = input.wallets.find(
    (item) => item.id === input.walletId && item.active,
  );

  if (!wallet) throw new Error("Escolha uma carteira ativa.");

  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error("O valor deve ser positivo.");
  }

  const projection = reconstructBalances(input.entries);

  const free =
    projection.find(
      (item) =>
        item.accountId === walletAccount(wallet.id) && item.currency === "BRL",
    )?.amountCents ?? 0;

  const reserved =
    projection.find(
      (item) =>
        item.accountId === reserveAccount(wallet.id) && item.currency === "BRL",
    )?.amountCents ?? 0;

  if (input.type === "reserve" && input.amountCents > free) {
    throw new Error("Saldo livre insuficiente para reservar esse valor.");
  }

  if (input.type === "release" && input.amountCents > reserved) {
    throw new Error("O valor liberado não pode superar o capital reservado.");
  }

  return makeOperation(
    input.type,
    resolveEffectiveAt(input),
    input.description?.trim() ||
      (input.type === "reserve"
        ? "Reserva de capital de giro"
        : "Liberação de capital reservado"),
    [
      {
        accountId:
          input.type === "reserve"
            ? reserveAccount(wallet.id)
            : walletAccount(wallet.id),
        side: "debit",
        amountCents: input.amountCents,
        currency: "BRL",
      },
      {
        accountId:
          input.type === "reserve"
            ? walletAccount(wallet.id)
            : reserveAccount(wallet.id),
        side: "credit",
        amountCents: input.amountCents,
        currency: "BRL",
      },
    ],
  );
}

export function createBalanceAdjustment(input: {
  wallet: Wallet;
  currentFreeCents: number;
  currentReservedCents: number;
  newTotalCents: number;
  reason: string;
  effectiveAt?: string;
  createdAt?: string;
}): {
  operation: Operation;
  previousTotalCents: number;
  differenceCents: number;
} {
  if (!input.wallet.active) {
    throw new Error("Ative a carteira antes de ajustar seu saldo.");
  }

  if (
    !Number.isSafeInteger(input.currentFreeCents) ||
    input.currentFreeCents < 0 ||
    !Number.isSafeInteger(input.currentReservedCents) ||
    input.currentReservedCents < 0 ||
    !Number.isSafeInteger(input.newTotalCents) ||
    input.newTotalCents < 0
  ) {
    throw new Error(
      "Os saldos precisam ser valores não negativos em centavos inteiros.",
    );
  }

  const previousTotalCents =
    input.currentFreeCents + input.currentReservedCents;

  if (!Number.isSafeInteger(previousTotalCents)) {
    throw new Error("O saldo atual excede o limite seguro de inteiros.");
  }

  const differenceCents = input.newTotalCents - previousTotalCents;

  if (!Number.isSafeInteger(differenceCents)) {
    throw new Error("A diferença excede o limite seguro de inteiros.");
  }

  if (differenceCents === 0) {
    throw new Error(
      "O saldo informado é igual ao saldo atual; nenhum ajuste é necessário.",
    );
  }

  if (differenceCents < 0 && -differenceCents > input.currentFreeCents) {
    throw new Error(
      "O ajuste reduziria o capital reservado. Libere valores reservados antes de reduzir o saldo total.",
    );
  }

  const amountCents = Math.abs(differenceCents);
  const walletSide = differenceCents > 0 ? "debit" : "credit";

  return {
    previousTotalCents,
    differenceCents,
    operation: makeOperation(
      "adjustment",
      resolveEffectiveAt(input),
      `AJUSTE_SALDO · ${input.wallet.name}`,
      [
        {
          accountId: walletAccount(input.wallet.id),
          side: walletSide,
          amountCents,
          currency: "BRL",
        },
        {
          accountId: "balance-adjustment-equity",
          side: walletSide === "debit" ? "credit" : "debit",
          amountCents,
          currency: "BRL",
        },
      ],
      {
        category: "AJUSTE_SALDO",
        notes: input.reason.trim(),
      },
    ),
  };
}

export function createSafeMovement(input: {
  type: "reserve" | "release";
  safe: Safe;
  wallet: Wallet;
  amountCents: number;
  entries: Awaited<ReturnType<LedgerRepository["getEntries"]>>;
  effectiveAt?: string;
  createdAt?: string;
}): Operation {
  if (!input.wallet.active || input.wallet.id !== input.safe.walletId) {
    throw new Error("O cofre precisa estar ligado a uma carteira ativa.");
  }

  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error("O valor deve ser positivo.");
  }

  const projection = reconstructBalances(input.entries);

  const free =
    projection.find(
      (item) =>
        item.accountId === walletAccount(input.wallet.id) &&
        item.currency === "BRL",
    )?.amountCents ?? 0;

  const safeBalance =
    projection.find(
      (item) =>
        item.accountId === safeAccount(input.safe.id) &&
        item.currency === "BRL",
    )?.amountCents ?? 0;

  if (input.type === "reserve" && input.amountCents > free) {
    throw new Error("Saldo livre insuficiente para reservar no cofre.");
  }

  if (input.type === "release" && input.amountCents > safeBalance) {
    throw new Error("O valor liberado não pode superar o saldo deste cofre.");
  }

  return makeOperation(
    input.type,
    resolveEffectiveAt(input),
    `${input.type === "reserve" ? "Reserva no cofre" : "Liberação do cofre"} · ${input.safe.name}`,
    input.type === "reserve"
      ? [
          {
            accountId: safeAccount(input.safe.id),
            side: "debit",
            amountCents: input.amountCents,
            currency: "BRL",
          },
          {
            accountId: walletAccount(input.wallet.id),
            side: "credit",
            amountCents: input.amountCents,
            currency: "BRL",
          },
        ]
      : [
          {
            accountId: walletAccount(input.wallet.id),
            side: "debit",
            amountCents: input.amountCents,
            currency: "BRL",
          },
          {
            accountId: safeAccount(input.safe.id),
            side: "credit",
            amountCents: input.amountCents,
            currency: "BRL",
          },
        ],
    {
      category: "COFRE",
      notes: input.safe.objective,
    },
  );
}

export function isLegacyDemo(operation: Operation): boolean {
  return (
    operation.idempotencyKey.startsWith("demo-") ||
    operation.idempotencyKey.startsWith("poc05:") ||
    operation.description.includes("[POC-05]") ||
    operation.description.includes("demonstração")
  );
}

export function walletAccount(walletId: string): string {
  return `wallet:${walletId}`;
}

export function reserveAccount(walletId: string): string {
  return `reserve:${walletId}`;
}

export function safeAccount(safeId: string): string {
  return `safe:${safeId}`;
}

function makeOperation(
  type: Operation["type"],
  effectiveAt: string,
  description: string,
  entries: Operation["entries"],
  details?: Operation["details"],
): Operation {
  const id = createUuidV4();

  return createOperation({
    id,
    idempotencyKey: `ric:${id}`,
    type,
    description,
    createdAt: new Date().toISOString(),
    effectiveAt,
    entries,
    ...(details ? { details } : {}),
  });
}

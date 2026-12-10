import {
  materializeEntries,
  operationFingerprint,
  validateOperation,
  type JournalEntry,
  type Operation,
} from "../domain";
import type {
  OutboxEvent,
  Schema4OutboxEvent,
  StoredOperation,
  SyncState,
} from "../storage/ledgerRepository";
import { canonicalizeJson } from "./canonicalJson";
import { validateRicPlanningData } from "../planning";

export interface FinanceSnapshotV4 {
  schemaVersion: 4;
  operations: StoredOperation[];
  entries: JournalEntry[];
  outbox: Schema4OutboxEvent[];
  sync_state: Array<
    Pick<SyncState, "key" | "nextSequence" | "cursor"> &
      Partial<Pick<SyncState, "wallets" | "ricData">>
  >;
}

export interface FinanceSnapshotV5 {
  schemaVersion: 5;
  operations: StoredOperation[];
  entries: JournalEntry[];
  outbox: OutboxEvent[];
  sync_state: SyncState[];
}

export type FinanceSnapshot = FinanceSnapshotV4 | FinanceSnapshotV5;

export interface SnapshotCounts {
  operations: number;
  entries: number;
  outbox: number;
  sync_state: number;
}

export interface CanonicalSnapshot {
  readonly json: string;
  readonly bytes: Uint8Array;
}

export const MAX_SNAPSHOT_RECORDS_PER_STORE = 100_000;

export function isCanonicalIsoDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  )
    return false;
  const timestamp = Date.parse(value);
  return (
    Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value
  );
}

export function canonicalizeSnapshot(
  snapshot: FinanceSnapshot,
): CanonicalSnapshot {
  const canonical = {
    schemaVersion: snapshot.schemaVersion,
    stores: {
      entries: [...snapshot.entries].sort((a, b) => compareString(a.id, b.id)),
      operations: [...snapshot.operations].sort((a, b) =>
        compareString(a.id, b.id),
      ),
      outbox: [...snapshot.outbox].sort((a, b) => {
        if (snapshot.schemaVersion === 4) return a.sequence - b.sequence;
        const left = a as OutboxEvent;
        const right = b as OutboxEvent;
        return (
          (left.localSequence ?? left.sequence) -
            (right.localSequence ?? right.sequence) ||
          (left.eventId < right.eventId
            ? -1
            : left.eventId > right.eventId
              ? 1
              : 0)
        );
      }),
      sync_state: [...snapshot.sync_state].sort((a, b) =>
        compareString(a.key, b.key),
      ),
    },
  };
  const json = canonicalizeJson(canonical);
  return { json, bytes: new TextEncoder().encode(json) };
}

export async function digestSnapshot(
  snapshot: FinanceSnapshot,
): Promise<string> {
  const bytes = canonicalizeSnapshot(snapshot).bytes;
  const digest = await requireSubtleCrypto().digest(
    "SHA-256",
    bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer,
  );
  return bytesToHex(new Uint8Array(digest));
}

export function validateFinanceSnapshot(
  snapshot: FinanceSnapshot,
): SnapshotCounts {
  if (
    !snapshot ||
    (snapshot.schemaVersion !== 4 && snapshot.schemaVersion !== 5)
  )
    throw new Error("Schema de snapshot incompatível.");
  assertExactKeys(
    snapshot,
    ["schemaVersion", "operations", "entries", "outbox", "sync_state"],
    "snapshot",
  );
  if (
    !Array.isArray(snapshot.operations) ||
    !Array.isArray(snapshot.entries) ||
    !Array.isArray(snapshot.outbox) ||
    !Array.isArray(snapshot.sync_state)
  ) {
    throw new Error("Snapshot não contém as quatro stores esperadas.");
  }
  if (
    [
      snapshot.operations,
      snapshot.entries,
      snapshot.outbox,
      snapshot.sync_state,
    ].some((rows) => rows.length > MAX_SNAPSHOT_RECORDS_PER_STORE)
  ) {
    throw new Error("Quantidade de registros excede o limite do backup.");
  }

  const operationById = new Map<string, StoredOperation>();
  const idempotencyKeys = new Set<string>();
  const reversalSources = new Set<string>();
  for (const stored of snapshot.operations) {
    assertExactKeys(
      stored,
      [
        "id",
        "idempotencyKey",
        "type",
        "description",
        "createdAt",
        "entries",
        "fingerprint",
      ],
      "operation",
      ["effectiveAt", "reversesOperationId", "details"],
    );
    validateOperation(stored);
    if (stored.details) {
      assertExactKeys(stored.details, [], "operation details", [
        "category",
        "subcategory",
        "notes",
      ]);
      for (const value of Object.values(stored.details)) {
        if (typeof value !== "string" || value.length > 2000)
          throw new Error("Detalhe de operação inválido no snapshot.");
      }
    }
    if (!isCanonicalIsoDate(stored.createdAt))
      throw new Error(`Data ISO UTC não canônica na operação ${stored.id}.`);
    if (
      stored.effectiveAt !== undefined &&
      !isCanonicalIsoDate(stored.effectiveAt)
    ) {
      throw new Error(
        `Data efetiva ISO UTC não canônica na operação ${stored.id}.`,
      );
    }
    if (operationById.has(stored.id))
      throw new Error("ID de operação duplicado no snapshot.");
    if (idempotencyKeys.has(stored.idempotencyKey))
      throw new Error("Chave de idempotência duplicada no snapshot.");
    if (
      !stored.fingerprint ||
      stored.fingerprint !== operationFingerprint(stored)
    ) {
      throw new Error(`Fingerprint inválido na operação ${stored.id}.`);
    }
    if (stored.reversesOperationId) {
      if (reversalSources.has(stored.reversesOperationId))
        throw new Error("Mais de um estorno para a mesma operação.");
      reversalSources.add(stored.reversesOperationId);
    }
    operationById.set(stored.id, stored);
    canonicalizeJson(stored);
  }
  for (const reversal of snapshot.operations) {
    if (!reversal.reversesOperationId) continue;
    const original = operationById.get(reversal.reversesOperationId);
    if (
      !original ||
      original.type === "reversal" ||
      reversal.entries.length !== original.entries.length
    ) {
      throw new Error(
        `Relação de estorno inválida na operação ${reversal.id}.`,
      );
    }
    const exactInverse = original.entries.every((entry, index) => {
      const inverse = reversal.entries[index];
      return (
        inverse !== undefined &&
        inverse.accountId === entry.accountId &&
        inverse.currency === entry.currency &&
        inverse.amountCents === entry.amountCents &&
        inverse.side === (entry.side === "debit" ? "credit" : "debit")
      );
    });
    if (!exactInverse)
      throw new Error(
        `Partidas de estorno divergentes na operação ${reversal.id}.`,
      );
  }

  const expectedEntries = snapshot.operations.flatMap((operation) =>
    materializeEntries(operation),
  );
  const actualEntries = [...snapshot.entries];
  const expectedEntryMap = uniqueBy(
    expectedEntries,
    (entry) => entry.id,
    "Partida derivada duplicada.",
  );
  const actualEntryMap = uniqueBy(
    actualEntries,
    (entry) => entry.id,
    "ID de partida duplicado.",
  );
  for (const entry of actualEntries) {
    assertExactKeys(
      entry,
      ["id", "operationId", "accountId", "side", "amountCents", "currency"],
      "entry",
    );
  }
  if (expectedEntryMap.size !== actualEntryMap.size)
    throw new Error("Quantidade de partidas não corresponde às operações.");
  for (const [id, expected] of expectedEntryMap) {
    const actual = actualEntryMap.get(id);
    if (!actual || canonicalizeJson(actual) !== canonicalizeJson(expected)) {
      throw new Error(`Partida divergente ou ausente: ${id}.`);
    }
  }

  if (snapshot.schemaVersion === 5) {
    validateSchema5Snapshot(snapshot, operationById);
    return {
      operations: snapshot.operations.length,
      entries: snapshot.entries.length,
      outbox: snapshot.outbox.length,
      sync_state: snapshot.sync_state.length,
    };
  }

  const outboxBySequence = new Map<number, Schema4OutboxEvent>();
  const eventIds = new Set<string>();
  for (const event of snapshot.outbox) {
    assertExactKeys(
      event,
      ["eventId", "sequence", "operationId", "createdAt", "status", "snapshot"],
      "outbox event",
      ["acknowledgedAt"],
    );
    if (
      !Number.isSafeInteger(event.sequence) ||
      event.sequence < 1 ||
      outboxBySequence.has(event.sequence)
    ) {
      throw new Error("Sequência de outbox inválida ou duplicada.");
    }
    if (!event.eventId.trim() || eventIds.has(event.eventId))
      throw new Error("ID de evento da outbox inválido ou duplicado.");
    if (event.status !== "pending" && event.status !== "acked")
      throw new Error("Status de evento inválido.");
    if (!isCanonicalIsoDate(event.createdAt))
      throw new Error("Data ISO UTC não canônica no evento de outbox.");
    if (
      event.status === "acked" &&
      (!event.acknowledgedAt || !isCanonicalIsoDate(event.acknowledgedAt))
    ) {
      throw new Error("Data de ACK ausente ou não canônica em ISO UTC.");
    }
    if (event.status === "pending" && event.acknowledgedAt !== undefined) {
      throw new Error("Evento pendente não pode ter data de ACK.");
    }
    const operation = operationById.get(event.operationId);
    if (!operation)
      throw new Error(
        `Evento aponta para operação inexistente: ${event.operationId}.`,
      );
    if (
      canonicalizeJson(event.snapshot) !==
        canonicalizeJson(operationForOutbox(operation)) ||
      event.createdAt !== operation.createdAt
    ) {
      throw new Error(
        `Snapshot do evento diverge da operação ${event.operationId}.`,
      );
    }
    outboxBySequence.set(event.sequence, event);
    eventIds.add(event.eventId);
    canonicalizeJson(event);
  }

  const eventCount = snapshot.outbox.length;
  for (let sequence = 1; sequence <= eventCount; sequence++) {
    if (!outboxBySequence.has(sequence))
      throw new Error("Sequências da outbox possuem lacuna.");
  }
  if (snapshot.outbox.some((event) => event.sequence > eventCount))
    throw new Error("Sequência da outbox fora do intervalo contínuo.");

  if (
    snapshot.sync_state.length !== 1 ||
    snapshot.sync_state[0].key !== "state"
  ) {
    throw new Error(
      "A store sync_state deve conter exatamente o registro state.",
    );
  }
  const syncState = snapshot.sync_state[0];
  assertExactKeys(syncState, ["key", "nextSequence", "cursor"], "sync_state", [
    "wallets",
    "ricData",
  ]);
  const walletIds = new Set<string>();
  if (syncState.wallets !== undefined) {
    if (!Array.isArray(syncState.wallets))
      throw new Error("Lista de carteiras inválida no snapshot.");
    for (const wallet of syncState.wallets) {
      assertExactKeys(
        wallet,
        ["id", "name", "identifier", "active", "createdAt", "updatedAt"],
        "wallet",
      );
      if (
        !wallet.id.trim() ||
        !wallet.name.trim() ||
        typeof wallet.identifier !== "string" ||
        typeof wallet.active !== "boolean" ||
        !isCanonicalIsoDate(wallet.createdAt) ||
        !isCanonicalIsoDate(wallet.updatedAt) ||
        walletIds.has(wallet.id)
      ) {
        throw new Error("Carteira inválida ou duplicada no snapshot.");
      }
      walletIds.add(wallet.id);
    }
  }
  if (syncState.ricData !== undefined) {
    validateRicPlanningData(syncState.ricData);
    for (const safe of syncState.ricData.safes) {
      if (
        (syncState.wallets !== undefined && !walletIds.has(safe.walletId)) ||
        (safe.goalId !== undefined &&
          !syncState.ricData.goals.some((goal) => goal.id === safe.goalId))
      ) {
        throw new Error(`Referência inválida no cofre ${safe.id}.`);
      }
    }
    for (const item of syncState.ricData.payables) {
      if (item.status === "paid")
        validatePlanningSettlement(
          item.operationId,
          item.walletId,
          item.amountCents,
          item.category,
          "expense",
          operationById,
          walletIds,
          syncState.wallets !== undefined,
        );
    }
    for (const item of syncState.ricData.receivables) {
      if (item.status === "received")
        validatePlanningSettlement(
          item.operationId,
          item.walletId,
          item.amountCents,
          item.category,
          "revenue",
          operationById,
          walletIds,
          syncState.wallets !== undefined,
        );
    }
  }
  if (
    !Number.isSafeInteger(syncState.nextSequence) ||
    syncState.nextSequence !== eventCount + 1 ||
    !Number.isSafeInteger(syncState.cursor) ||
    syncState.cursor < 0 ||
    syncState.cursor > eventCount
  ) {
    throw new Error("nextSequence ou cursor inválido.");
  }
  let continuousAckCursor = 0;
  while (outboxBySequence.get(continuousAckCursor + 1)?.status === "acked")
    continuousAckCursor++;
  if (syncState.cursor !== continuousAckCursor)
    throw new Error("Cursor não corresponde ao prefixo contínuo de ACKs.");

  return {
    operations: snapshot.operations.length,
    entries: snapshot.entries.length,
    outbox: snapshot.outbox.length,
    sync_state: snapshot.sync_state.length,
  };
}

function validateSchema5Snapshot(
  snapshot: FinanceSnapshotV5,
  operationById: ReadonlyMap<string, StoredOperation>,
): void {
  const eventIds = new Set<string>();
  const localSequences = new Map<number, OutboxEvent>();
  const deviceSequences = new Map<string, Map<number, OutboxEvent>>();
  const legacySequences = new Map<number, OutboxEvent>();
  const financeOperationIds = new Set<string>();

  for (const event of snapshot.outbox) {
    assertExactKeys(
      event,
      ["eventId", "sequence", "createdAt", "status"],
      "outbox event schema 5",
      [
        "localSequence",
        "deviceId",
        "operationId",
        "entityId",
        "eventType",
        "payloadVersion",
        "schemaVersion",
        "payload",
        "snapshot",
        "acknowledgedAt",
      ],
    );
    if (
      typeof event.eventId !== "string" ||
      !event.eventId.trim() ||
      eventIds.has(event.eventId) ||
      !Number.isSafeInteger(event.sequence) ||
      event.sequence < 1 ||
      !Number.isSafeInteger(event.localSequence) ||
      (event.localSequence ?? 0) < 1 ||
      localSequences.has(event.localSequence ?? -1)
    ) {
      throw new Error(
        "ID ou sequência local do evento de outbox inválido ou duplicado.",
      );
    }
    if (event.deviceId !== undefined && !isUuidV4(event.deviceId))
      throw new Error(
        "Identidade de dispositivo inválida no evento de outbox.",
      );
    for (const version of [event.schemaVersion, event.payloadVersion]) {
      if (
        version !== undefined &&
        (!Number.isSafeInteger(version) || version < 1)
      ) {
        throw new Error(
          "Versão do envelope ou payload inválida no evento de outbox.",
        );
      }
    }
    if (
      event.eventType !== undefined &&
      (typeof event.eventType !== "string" || !event.eventType.trim())
    ) {
      throw new Error("Tipo do evento de outbox inválido.");
    }
    if (
      event.operationId !== undefined &&
      (typeof event.operationId !== "string" || !event.operationId.trim())
    ) {
      throw new Error("Referência de operação inválida no evento de outbox.");
    }
    if (
      event.entityId !== undefined &&
      (typeof event.entityId !== "string" || !event.entityId.trim())
    ) {
      throw new Error("Referência de entidade inválida no evento de outbox.");
    }
    if (event.status !== "pending" && event.status !== "acked")
      throw new Error("Status de evento inválido.");
    if (!isCanonicalIsoDate(event.createdAt))
      throw new Error("Data ISO UTC não canônica no evento de outbox.");
    if (
      event.status === "acked" &&
      (!event.acknowledgedAt || !isCanonicalIsoDate(event.acknowledgedAt))
    ) {
      throw new Error("Data de ACK ausente ou não canônica em ISO UTC.");
    }
    if (event.status === "pending" && event.acknowledgedAt !== undefined) {
      throw new Error("Evento pendente não pode ter data de ACK.");
    }
    if (event.payload !== undefined) canonicalizeJson(event.payload);

    const sequenceMap = event.deviceId
      ? getOrCreate(deviceSequences, event.deviceId)
      : legacySequences;
    if (sequenceMap.has(event.sequence))
      throw new Error("Sequência duplicada para dispositivo na outbox.");
    sequenceMap.set(event.sequence, event);
    localSequences.set(event.localSequence!, event);
    eventIds.add(event.eventId);

    const isFinancial =
      event.eventType === "financial_operation.created" ||
      (event.eventType === undefined &&
        (event.operationId !== undefined || event.snapshot !== undefined));
    if (isFinancial) {
      const operationId = event.operationId ?? event.snapshot?.id;
      const operation = operationId
        ? operationById.get(operationId)
        : undefined;
      const payloadOperation = isOperation(event.payload)
        ? event.payload
        : event.snapshot;
      if (!operation || !payloadOperation)
        throw new Error(
          `Evento financeiro sem operação ou payload correspondente (${operationId ?? "sem ID"}).`,
        );
      assertExactKeys(
        payloadOperation,
        ["id", "idempotencyKey", "type", "description", "createdAt", "entries"],
        "financial event payload",
        ["effectiveAt", "reversesOperationId", "details"],
      );
      validateOperation(payloadOperation);
      if (
        payloadOperation.effectiveAt !== undefined &&
        !isCanonicalIsoDate(payloadOperation.effectiveAt)
      ) {
        throw new Error(
          `Data efetiva ISO UTC não canônica no payload financeiro ${payloadOperation.id}.`,
        );
      }
      if (financeOperationIds.has(operation.id))
        throw new Error(
          `Mais de um evento financeiro para a operação ${operation.id}.`,
        );
      if (
        canonicalizeJson(operationForOutbox(operation)) !==
          canonicalizeJson(operationForOutbox(payloadOperation)) ||
        event.createdAt !== operation.createdAt
      ) {
        throw new Error(
          `Payload do evento diverge da operação ${operation.id}.`,
        );
      }
      if (event.operationId !== undefined && event.operationId !== operation.id)
        throw new Error("ID de operação divergente no evento financeiro.");
      financeOperationIds.add(operation.id);
    } else if (
      event.eventType === "wallet.changed" ||
      event.eventType?.startsWith("planning.")
    ) {
      validateEntityOutboxPayload(event);
    } else if (event.payload === undefined && event.snapshot === undefined) {
      throw new Error(`Evento ${event.eventId} não contém payload.`);
    }
    canonicalizeJson(event);
  }

  validateContiguousSequenceMap(legacySequences, "Eventos legados");
  for (const [deviceId, events] of deviceSequences)
    validateContiguousSequenceMap(events, `Dispositivo ${deviceId}`);
  validateContiguousSequenceMap(localSequences, "Ordem local");

  if (
    snapshot.sync_state.length !== 1 ||
    snapshot.sync_state[0]?.key !== "state"
  ) {
    throw new Error(
      "A store sync_state deve conter exatamente o registro state.",
    );
  }
  const state = snapshot.sync_state[0];
  assertExactKeys(
    state,
    ["key", "nextSequence", "cursor"],
    "sync_state schema 5",
    [
      "deviceAckSequence",
      "deviceId",
      "nextDeviceSequence",
      "wallets",
      "ricData",
    ],
  );
  if (
    !Number.isSafeInteger(state.nextSequence) ||
    state.nextSequence !== localSequences.size + 1 ||
    !Number.isSafeInteger(state.cursor) ||
    state.cursor < 0 ||
    state.cursor > localSequences.size
  ) {
    throw new Error("nextSequence ou cursor inválido no schema 5.");
  }
  if (state.deviceId !== undefined && !isUuidV4(state.deviceId))
    throw new Error("Identidade do dispositivo inválida em sync_state.");
  if (
    state.deviceId !== undefined &&
    (!Number.isSafeInteger(state.nextDeviceSequence) ||
      (state.nextDeviceSequence ?? 0) < 1)
  ) {
    throw new Error("Próxima sequência do dispositivo ausente ou inválida.");
  }
  if (state.deviceId === undefined && state.deviceAckSequence !== undefined) {
    throw new Error(
      "ACK por dispositivo sem identidade de dispositivo em sync_state.",
    );
  }

  const localAckPrefix = contiguousLocalAckPrefix(localSequences);
  if (state.cursor !== localAckPrefix)
    throw new Error(
      "Cursor não corresponde ao prefixo contínuo de ACKs locais.",
    );
  const ownDeviceEvents = state.deviceId
    ? (deviceSequences.get(state.deviceId) ?? new Map())
    : new Map();
  const maxOwnSequence = ownDeviceEvents.size
    ? Math.max(...ownDeviceEvents.keys())
    : 0;
  if (state.deviceId && state.nextDeviceSequence !== maxOwnSequence + 1) {
    throw new Error(
      "Próxima sequência do dispositivo não corresponde ao histórico da outbox.",
    );
  }
  const ownAckPrefix = state.deviceId
    ? contiguousDeviceAckPrefix(ownDeviceEvents)
    : 0;
  if ((state.deviceAckSequence ?? 0) !== ownAckPrefix) {
    throw new Error(
      "deviceAckSequence não corresponde ao prefixo contínuo comprovado.",
    );
  }

  const walletIds = new Set<string>();
  if (state.wallets !== undefined) {
    if (!Array.isArray(state.wallets))
      throw new Error("Lista de carteiras inválida no snapshot.");
    for (const wallet of state.wallets) {
      assertExactKeys(
        wallet,
        ["id", "name", "identifier", "active", "createdAt", "updatedAt"],
        "wallet",
      );
      if (
        !wallet.id.trim() ||
        !wallet.name.trim() ||
        typeof wallet.identifier !== "string" ||
        typeof wallet.active !== "boolean" ||
        !isCanonicalIsoDate(wallet.createdAt) ||
        !isCanonicalIsoDate(wallet.updatedAt) ||
        walletIds.has(wallet.id)
      ) {
        throw new Error("Carteira inválida ou duplicada no snapshot.");
      }
      walletIds.add(wallet.id);
    }
  }
  if (state.ricData !== undefined) {
    validateRicPlanningData(state.ricData);
    for (const safe of state.ricData.safes) {
      if (
        (state.wallets !== undefined && !walletIds.has(safe.walletId)) ||
        (safe.goalId !== undefined &&
          !state.ricData.goals.some((goal) => goal.id === safe.goalId))
      ) {
        throw new Error(`Referência inválida no cofre ${safe.id}.`);
      }
    }
    for (const item of state.ricData.payables) {
      if (item.status === "paid")
        validatePlanningSettlement(
          item.operationId,
          item.walletId,
          item.amountCents,
          item.category,
          "expense",
          operationById,
          walletIds,
          state.wallets !== undefined,
        );
    }
    for (const item of state.ricData.receivables) {
      if (item.status === "received")
        validatePlanningSettlement(
          item.operationId,
          item.walletId,
          item.amountCents,
          item.category,
          "revenue",
          operationById,
          walletIds,
          state.wallets !== undefined,
        );
    }
  }
}

function validateEntityOutboxPayload(event: OutboxEvent): void {
  if (!event.payload || !isRecord(event.payload))
    throw new Error(
      `Evento de entidade sem payload válido (${event.eventId}).`,
    );
  const payload = event.payload;
  assertExactKeys(
    payload,
    ["entityType", "entityId", "change", "entity"],
    "entity change payload",
  );
  const typeToEvent: Record<string, string> = {
    wallet: "wallet.changed",
    payable: "planning.payable.changed",
    receivable: "planning.receivable.changed",
    goal: "planning.goal.changed",
    safe: "planning.safe.changed",
    budget: "planning.budget.changed",
  };
  if (
    typeof payload.entityType !== "string" ||
    typeToEvent[payload.entityType] !== event.eventType ||
    typeof payload.entityId !== "string" ||
    payload.entityId !== event.entityId ||
    (payload.change !== "created" && payload.change !== "updated") ||
    !isRecord(payload.entity) ||
    payload.entity.id !== payload.entityId
  ) {
    throw new Error(`Payload de entidade divergente (${event.eventId}).`);
  }
  if (payload.entityType === "wallet") {
    const wallet = payload.entity;
    assertExactKeys(
      wallet,
      ["id", "name", "identifier", "active", "createdAt", "updatedAt"],
      "wallet event payload",
    );
    if (
      typeof wallet.name !== "string" ||
      !wallet.name.trim() ||
      typeof wallet.identifier !== "string" ||
      typeof wallet.active !== "boolean" ||
      !isCanonicalIsoDate(wallet.createdAt) ||
      !isCanonicalIsoDate(wallet.updatedAt)
    ) {
      throw new Error(`Carteira inválida no evento ${event.eventId}.`);
    }
    return;
  }
  const key = (
    {
      payable: "payables",
      receivable: "receivables",
      goal: "goals",
      safe: "safes",
      budget: "budgets",
    } as const
  )[
    payload.entityType as "payable" | "receivable" | "goal" | "safe" | "budget"
  ];
  const data = {
    payables: [],
    receivables: [],
    goals: [],
    safes: [],
    budgets: [],
    [key]: [payload.entity],
  };
  validateRicPlanningData(data);
}

function contiguousLocalAckPrefix(
  events: ReadonlyMap<number, OutboxEvent>,
): number {
  let sequence = 0;
  while (events.get(sequence + 1)?.status === "acked") sequence++;
  return sequence;
}

function contiguousDeviceAckPrefix(
  events: ReadonlyMap<number, OutboxEvent>,
): number {
  let sequence = 0;
  while (events.get(sequence + 1)?.status === "acked") sequence++;
  return sequence;
}

function validateContiguousSequenceMap(
  events: ReadonlyMap<number, OutboxEvent>,
  label: string,
): void {
  for (let sequence = 1; sequence <= events.size; sequence++) {
    if (!events.has(sequence))
      throw new Error(`${label} possuem lacuna de sequência.`);
  }
  if ([...events.keys()].some((sequence) => sequence > events.size))
    throw new Error(`${label} possuem sequência fora do intervalo contínuo.`);
}

function getOrCreate<K, V>(
  map: Map<K, Map<number, V>>,
  key: K,
): Map<number, V> {
  let nested = map.get(key);
  if (!nested) {
    nested = new Map<number, V>();
    map.set(key, nested);
  }
  return nested;
}

function isUuidV4(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isOperation(value: unknown): value is Operation {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    typeof value.id === "string"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireSubtleCrypto(): SubtleCrypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error(
      "Web Crypto indisponível. Abra a aplicação em um contexto seguro (HTTPS).",
    );
  }
  return globalThis.crypto.subtle;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

function uniqueBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  error: string,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (map.has(key)) throw new Error(error);
    map.set(key, item);
  }
  return map;
}

function validatePlanningSettlement(
  operationId: string | undefined,
  walletId: string | undefined,
  amountCents: number,
  category: string,
  type: "expense" | "revenue",
  operationById: ReadonlyMap<string, StoredOperation>,
  walletIds: ReadonlySet<string>,
  walletListProvided: boolean,
): void {
  const operation = operationId ? operationById.get(operationId) : undefined;
  const amountAccount = type === "expense" ? "expenses" : "income";
  const amountSide = type === "expense" ? "debit" : "credit";
  const walletSide = type === "expense" ? "credit" : "debit";
  if (
    !operation ||
    !walletId ||
    operation.type !== type ||
    operation.details?.category !== category ||
    !operation.entries.some(
      (entry) =>
        entry.accountId === amountAccount &&
        entry.side === amountSide &&
        entry.amountCents === amountCents,
    ) ||
    !operation.entries.some(
      (entry) =>
        entry.accountId === `wallet:${walletId}` &&
        entry.side === walletSide &&
        entry.amountCents === amountCents,
    ) ||
    (walletListProvided && !walletIds.has(walletId))
  ) {
    throw new Error(
      `Baixa prevista sem operação financeira correspondente (${operationId ?? "sem ID"}).`,
    );
  }
}

function compareString(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertExactKeys(
  value: object,
  required: readonly string[],
  label: string,
  optional: readonly string[] = [],
): void {
  const actual = Object.keys(value).sort(compareString);
  const expected = [
    ...required,
    ...optional.filter((key) => Object.hasOwn(value, key)),
  ].sort(compareString);
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    throw new Error(`Campos incompatíveis em ${label}.`);
  }
}

function operationForOutbox(operation: Operation): Operation {
  return {
    id: operation.id,
    idempotencyKey: operation.idempotencyKey,
    type: operation.type,
    description: operation.description,
    createdAt: operation.createdAt,
    ...(operation.effectiveAt !== undefined
      ? { effectiveAt: operation.effectiveAt }
      : {}),
    ...(operation.reversesOperationId
      ? { reversesOperationId: operation.reversesOperationId }
      : {}),
    ...(operation.details ? { details: operation.details } : {}),
    entries: operation.entries,
  };
}

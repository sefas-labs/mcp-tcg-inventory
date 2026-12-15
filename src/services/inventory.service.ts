import type { DatabaseSync } from 'node:sqlite';
import type { CardRepository } from '../db/cards.repository.ts';
import { prepare, type Statement } from '../db/statement.ts';
import { withImmediateTransaction } from '../db/transaction.ts';
import { toMovement, type MovementRow } from '../db/types.ts';
import type {
  Direction,
  InReason,
  OutReason,
  StockChangeResult,
  StockReason,
} from '../domain/schemas.ts';
import { AppError, cardNotFound } from '../errors.ts';

export interface StockChange {
  cardId: number;
  direction: Direction;
  quantity: number;
  reason: StockReason;
  note: string | null;
}

export interface AddStockInput {
  cardId: number;
  quantity: number;
  reason: InReason;
  note?: string | null;
}

export interface RemoveStockInput {
  cardId: number;
  quantity: number;
  reason: OutReason;
  note?: string | null;
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

const SQL = {
  // The "quantity >= ?" guard makes an overdraw update no row instead of hitting the CHECK.
  removeQuantity: `
    UPDATE cards SET quantity = quantity - ?, updated_at = ${NOW}
    WHERE id = ? AND quantity >= ?
    RETURNING quantity`,
  addQuantity: `
    UPDATE cards SET quantity = quantity + ?, updated_at = ${NOW}
    WHERE id = ?
    RETURNING quantity`,
  insertMovement: `
    INSERT INTO stock_movements (card_id, direction, quantity, reason, note, balance_after)
    VALUES (?, ?, ?, ?, ?, ?)
    RETURNING *`,
} as const;

function insufficientStock(
  quantity: number,
  cardId: number,
  name: string,
  stock: number,
): AppError {
  return new AppError(
    'INSUFFICIENT_STOCK',
    `Cannot remove ${quantity} of card ${cardId} (${name}): only ${stock} in stock.`,
  );
}

/** Stock changes: each one updates the card and appends a movement in one transaction. */
export class InventoryService {
  private readonly db: DatabaseSync;
  private readonly cards: CardRepository;
  private readonly addQuantityStatement: Statement<{ quantity: number }>;
  private readonly removeQuantityStatement: Statement<{ quantity: number }>;
  private readonly insertMovementStatement: Statement<MovementRow>;

  constructor(db: DatabaseSync, cards: CardRepository) {
    this.db = db;
    this.cards = cards;
    this.addQuantityStatement = prepare(db, SQL.addQuantity);
    this.removeQuantityStatement = prepare(db, SQL.removeQuantity);
    this.insertMovementStatement = prepare(db, SQL.insertMovement);
  }

  /**
   * The shared read-check-write step. The caller must hold a transaction, so the seed can
   * apply many changes atomically and add/remove can each wrap one.
   */
  applyStockChange(change: StockChange): StockChangeResult {
    if (!this.db.isTransaction) {
      throw new Error('applyStockChange must run inside a transaction');
    }
    const card = this.cards.findById(change.cardId);
    if (card === undefined) {
      throw cardNotFound(change.cardId);
    }
    const isRemoval = change.direction === 'out';
    if (isRemoval && change.quantity > card.quantity) {
      throw insufficientStock(change.quantity, card.id, card.name, card.quantity);
    }

    const updated = isRemoval
      ? this.removeQuantityStatement.get(change.quantity, change.cardId, change.quantity)
      : this.addQuantityStatement.get(change.quantity, change.cardId);
    if (updated === undefined) {
      // Cannot happen while the write lock is held; kept so a logic error never goes unnoticed.
      throw insufficientStock(change.quantity, card.id, card.name, card.quantity);
    }

    const movement = this.insertMovementStatement.get(
      change.cardId,
      change.direction,
      change.quantity,
      change.reason,
      change.note,
      updated.quantity,
    );
    if (movement === undefined) {
      throw new Error('INSERT … RETURNING returned no row');
    }
    return {
      card_id: card.id,
      card_name: card.name,
      previous_quantity: card.quantity,
      new_quantity: updated.quantity,
      movement: toMovement(movement),
    };
  }

  addStock(input: AddStockInput): StockChangeResult {
    return withImmediateTransaction(this.db, () =>
      this.applyStockChange({
        cardId: input.cardId,
        direction: 'in',
        quantity: input.quantity,
        reason: input.reason,
        note: input.note ?? null,
      }),
    );
  }

  removeStock(input: RemoveStockInput): StockChangeResult {
    return withImmediateTransaction(this.db, () =>
      this.applyStockChange({
        cardId: input.cardId,
        direction: 'out',
        quantity: input.quantity,
        reason: input.reason,
        note: input.note ?? null,
      }),
    );
  }
}

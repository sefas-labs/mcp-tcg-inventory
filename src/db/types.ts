// Row shapes as node:sqlite returns them, and the mappers that turn them into domain objects.
// node:sqlite rows have a null prototype; mappers always build fresh plain objects with exactly
// the schema keys.
import {
  Condition,
  Direction,
  Finish,
  Game,
  StockReason,
  type CardDetail,
  type CardSummary,
  type LowStockItem,
  type Movement,
} from '../domain/schemas.ts';

export interface CardRow {
  id: number;
  game: string;
  name: string;
  set_code: string;
  set_name: string | null;
  collector_number: string;
  rarity: string | null;
  language: string;
  condition: string;
  finish: string;
  quantity: number;
  min_stock: number | null;
  price_cents: number | null;
  scryfall_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MovementRow {
  id: number;
  card_id: number;
  direction: string;
  quantity: number;
  reason: string;
  note: string | null;
  balance_after: number;
  created_at: string;
}

/** A low-stock query row: the card plus the minimum that was applied to it. */
export interface LowStockRow extends CardRow {
  effective_min: number;
}

export interface NewCard {
  game: Game;
  name: string;
  set_code: string;
  set_name: string | null;
  collector_number: string;
  rarity: string | null;
  language: string;
  condition: Condition;
  finish: Finish;
  min_stock: number | null;
  price_cents: number | null;
  scryfall_id: string | null;
}

// The enum columns are parsed rather than cast: `game` has no DB CHECK (adding a game must not
// need a table rebuild), so a row written by another tool could hold anything.
function summaryFields(row: CardRow, minStock: number): CardSummary {
  return {
    id: row.id,
    game: Game.parse(row.game),
    name: row.name,
    set_code: row.set_code,
    set_name: row.set_name,
    collector_number: row.collector_number,
    language: row.language,
    condition: Condition.parse(row.condition),
    finish: Finish.parse(row.finish),
    quantity: row.quantity,
    min_stock: minStock,
    price_cents: row.price_cents,
    scryfall_id: row.scryfall_id,
  };
}

export function effectiveMinStock(row: CardRow, defaultMinStock: number): number {
  return row.min_stock ?? defaultMinStock;
}

export function toCardSummary(row: CardRow, defaultMinStock: number): CardSummary {
  return summaryFields(row, effectiveMinStock(row, defaultMinStock));
}

export function toCardDetail(row: CardRow, defaultMinStock: number): CardDetail {
  const minStock = effectiveMinStock(row, defaultMinStock);
  return {
    ...summaryFields(row, minStock),
    rarity: row.rarity,
    min_stock_override: row.min_stock,
    is_low_stock: row.quantity < minStock,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toLowStockItem(row: LowStockRow): LowStockItem {
  return {
    ...summaryFields(row, row.effective_min),
    shortfall: row.effective_min - row.quantity,
  };
}

export function toMovement(row: MovementRow): Movement {
  return {
    id: row.id,
    direction: Direction.parse(row.direction),
    quantity: row.quantity,
    reason: StockReason.parse(row.reason),
    note: row.note,
    balance_after: row.balance_after,
    created_at: row.created_at,
  };
}

import type { DatabaseSync } from 'node:sqlite';
import type { CardDetail, CardSummary, Game, LowStockItem, Movement } from '../domain/schemas.ts';
import { prepare, type Statement } from './statement.ts';
import {
  toCardDetail,
  toCardSummary,
  toLowStockItem,
  toMovement,
  type CardRow,
  type LowStockRow,
  type MovementRow,
  type NewCard,
} from './types.ts';

export interface CardSearch {
  query: string | null;
  game: Game | null;
  setCode: string | null;
  inStockOnly: boolean;
  limit: number;
  offset: number;
}

export interface LowStockFilter {
  game: Game | null;
  /** Overrides every card's minimum (and the default) when not null. */
  threshold: number | null;
  limit: number;
}

export interface GameSummary {
  game: string;
  distinct_cards: number;
  total_units: number;
  low_stock: number;
  inventory_value_cents: number;
}

export interface InventorySummaryData {
  default_min_stock: number;
  totals: {
    distinct_cards: number;
    total_units: number;
    out_of_stock: number;
    low_stock: number;
    inventory_value_cents: number;
    cards_without_price: number;
  };
  by_game: GameSummary[];
}

interface GameSummaryRow extends GameSummary {
  out_of_stock: number;
  cards_without_price: number;
}

const LIKE_SPECIAL_CHARACTERS = /[\\%_]/g;

/** Escapes LIKE wildcards so user text matches literally (used with ESCAPE '\'). */
export function escapeLike(value: string): string {
  return value.replace(LIKE_SPECIAL_CHARACTERS, '\\$&');
}

// Optional filters are written as "(? IS NULL OR column = ?)" so each statement is prepared
// once; the caller binds the value twice, or null twice to disable the filter.
const SEARCH_FILTER = `
  WHERE (? IS NULL OR name LIKE '%' || ? || '%' ESCAPE '\\')
    AND (? IS NULL OR game = ?)
    AND (? IS NULL OR set_code = ? COLLATE NOCASE)
    AND (? = 0 OR quantity > 0)`;

const SQL = {
  count: 'SELECT COUNT(*) AS total FROM cards',
  insert: `
    INSERT INTO cards (game, name, set_code, set_name, collector_number, rarity, language,
                       condition, finish, min_stock, price_cents, scryfall_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id`,
  findById: 'SELECT * FROM cards WHERE id = ?',
  searchCount: `SELECT COUNT(*) AS total FROM cards ${SEARCH_FILTER}`,
  search: `
    SELECT * FROM cards ${SEARCH_FILTER}
    ORDER BY name, set_code, collector_number, id
    LIMIT ? OFFSET ?`,
  recentMovements: `
    SELECT * FROM stock_movements WHERE card_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ?`,
  // COUNT(*) OVER () is computed before LIMIT, so every row carries the full total.
  lowStock: `
    SELECT *, COUNT(*) OVER () AS total_count
    FROM (
      SELECT *, COALESCE(?, min_stock, ?) AS effective_min
      FROM cards
      WHERE (? IS NULL OR game = ?)
    )
    WHERE quantity < effective_min
    ORDER BY effective_min - quantity DESC, name, id
    LIMIT ?`,
  summaryByGame: `
    SELECT game,
           COUNT(*)                                  AS distinct_cards,
           SUM(quantity)                             AS total_units,
           SUM(quantity < COALESCE(min_stock, ?))    AS low_stock,
           SUM(quantity = 0)                         AS out_of_stock,
           SUM(quantity * COALESCE(price_cents, 0))  AS inventory_value_cents,
           SUM(price_cents IS NULL)                  AS cards_without_price
    FROM cards
    GROUP BY game
    ORDER BY game`,
} as const;

/** Read access to cards and their movements, returning domain objects. */
export class CardRepository {
  readonly defaultMinStock: number;
  private readonly countStatement: Statement<{ total: number }>;
  private readonly insertStatement: Statement<{ id: number }>;
  private readonly findByIdStatement: Statement<CardRow>;
  private readonly searchCountStatement: Statement<{ total: number }>;
  private readonly searchStatement: Statement<CardRow>;
  private readonly recentMovementsStatement: Statement<MovementRow>;
  private readonly lowStockStatement: Statement<LowStockRow & { total_count: number }>;
  private readonly summaryStatement: Statement<GameSummaryRow>;

  constructor(db: DatabaseSync, defaultMinStock: number) {
    this.defaultMinStock = defaultMinStock;
    this.countStatement = prepare(db, SQL.count);
    this.insertStatement = prepare(db, SQL.insert);
    this.findByIdStatement = prepare(db, SQL.findById);
    this.searchCountStatement = prepare(db, SQL.searchCount);
    this.searchStatement = prepare(db, SQL.search);
    this.recentMovementsStatement = prepare(db, SQL.recentMovements);
    this.lowStockStatement = prepare(db, SQL.lowStock);
    this.summaryStatement = prepare(db, SQL.summaryByGame);
  }

  count(): number {
    return this.countStatement.get()?.total ?? 0;
  }

  /** Inserts a card with quantity 0; stock is added through InventoryService. */
  insert(card: NewCard): number {
    const row = this.insertStatement.get(
      card.game,
      card.name,
      card.set_code,
      card.set_name,
      card.collector_number,
      card.rarity,
      card.language,
      card.condition,
      card.finish,
      card.min_stock,
      card.price_cents,
      card.scryfall_id,
    );
    if (row === undefined) {
      throw new Error('INSERT … RETURNING returned no row');
    }
    return row.id;
  }

  findById(id: number): CardDetail | undefined {
    const row = this.findByIdStatement.get(id);
    return row === undefined ? undefined : toCardDetail(row, this.defaultMinStock);
  }

  search(filter: CardSearch): { total: number; items: CardSummary[] } {
    const pattern = filter.query === null ? null : escapeLike(filter.query);
    const filterParams = [
      pattern,
      pattern,
      filter.game,
      filter.game,
      filter.setCode,
      filter.setCode,
      filter.inStockOnly ? 1 : 0,
    ];
    // A separate COUNT keeps `total` right even when the offset is past the last row.
    const total = this.searchCountStatement.get(...filterParams)?.total ?? 0;
    const rows = this.searchStatement.all(...filterParams, filter.limit, filter.offset);
    return { total, items: rows.map((row) => toCardSummary(row, this.defaultMinStock)) };
  }

  recentMovements(cardId: number, limit: number): Movement[] {
    return this.recentMovementsStatement.all(cardId, limit).map(toMovement);
  }

  lowStock(filter: LowStockFilter): { total: number; items: LowStockItem[] } {
    const rows = this.lowStockStatement.all(
      filter.threshold,
      this.defaultMinStock,
      filter.game,
      filter.game,
      filter.limit,
    );
    return { total: rows[0]?.total_count ?? 0, items: rows.map(toLowStockItem) };
  }

  summary(): InventorySummaryData {
    const rows = this.summaryStatement.all(this.defaultMinStock);
    const totals = {
      distinct_cards: 0,
      total_units: 0,
      out_of_stock: 0,
      low_stock: 0,
      inventory_value_cents: 0,
      cards_without_price: 0,
    };
    const byGame: GameSummary[] = [];
    for (const row of rows) {
      totals.distinct_cards += row.distinct_cards;
      totals.total_units += row.total_units;
      totals.out_of_stock += row.out_of_stock;
      totals.low_stock += row.low_stock;
      totals.inventory_value_cents += row.inventory_value_cents;
      totals.cards_without_price += row.cards_without_price;
      byGame.push({
        game: row.game,
        distinct_cards: row.distinct_cards,
        total_units: row.total_units,
        low_stock: row.low_stock,
        inventory_value_cents: row.inventory_value_cents,
      });
    }
    return { default_min_stock: this.defaultMinStock, totals, by_game: byGame };
  }
}

// Domain enums and the output shapes shared by tools, resources and the DB mappers. Every
// mapper returns exactly these keys: the SDK client validates structured tool output against
// the JSON Schema generated from them.
import * as z from 'zod';

export const Game = z.enum(['mtg', 'pokemon', 'onepiece', 'lorcana', 'yugioh', 'other']);
export type Game = z.infer<typeof Game>;

export const Condition = z.enum(['NM', 'LP', 'MP', 'HP', 'DMG']);
export type Condition = z.infer<typeof Condition>;

export const Finish = z.enum(['nonfoil', 'foil', 'etched', 'reverse_holo']);
export type Finish = z.infer<typeof Finish>;

// Which reasons fit which direction is enforced here; the DB CHECK only knows the full list.
export const InReason = z.enum(['purchase', 'trade_in', 'return', 'adjustment']);
export type InReason = z.infer<typeof InReason>;

export const OutReason = z.enum(['sale', 'trade_out', 'damaged', 'lost', 'adjustment']);
export type OutReason = z.infer<typeof OutReason>;

export const StockReason = z.enum([
  'initial',
  'purchase',
  'trade_in',
  'return',
  'sale',
  'trade_out',
  'damaged',
  'lost',
  'adjustment',
]);
export type StockReason = z.infer<typeof StockReason>;

export const Direction = z.enum(['in', 'out']);
export type Direction = z.infer<typeof Direction>;

export const CardId = z.number().int().positive();

const Count = z.number().int().nonnegative();

export const CardSummarySchema = z.object({
  id: CardId,
  game: Game,
  name: z.string(),
  set_code: z.string(),
  set_name: z.string().nullable(),
  collector_number: z.string(),
  language: z.string(),
  condition: Condition,
  finish: Finish,
  quantity: Count,
  /** Effective minimum: the card's own min_stock, or the configured default. */
  min_stock: Count,
  price_cents: Count.nullable(),
  scryfall_id: z.string().nullable(),
});
export type CardSummary = z.infer<typeof CardSummarySchema>;

export const CardDetailSchema = CardSummarySchema.extend({
  rarity: z.string().nullable(),
  /** The card's own min_stock; null means the configured default applies. */
  min_stock_override: Count.nullable(),
  is_low_stock: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CardDetail = z.infer<typeof CardDetailSchema>;

export const MovementSchema = z.object({
  id: CardId,
  direction: Direction,
  quantity: z.number().int().positive(),
  reason: StockReason,
  note: z.string().nullable(),
  balance_after: Count,
  created_at: z.string(),
});
export type Movement = z.infer<typeof MovementSchema>;

export const LowStockItemSchema = CardSummarySchema.extend({
  shortfall: z.number().int().positive(),
});
export type LowStockItem = z.infer<typeof LowStockItemSchema>;

export const StockChangeSchema = z.object({
  card_id: CardId,
  card_name: z.string(),
  previous_quantity: Count,
  new_quantity: Count,
  movement: MovementSchema,
});
export type StockChangeResult = z.infer<typeof StockChangeSchema>;

export const CardWithMovementsSchema = z.object({
  card: CardDetailSchema,
  recent_movements: z.array(MovementSchema),
});
export type CardWithMovements = z.infer<typeof CardWithMovementsSchema>;

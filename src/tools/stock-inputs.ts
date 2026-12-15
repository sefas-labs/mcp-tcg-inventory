// Input fields shared by add_stock and remove_stock.
import * as z from 'zod';
import { CardId } from '../domain/schemas.ts';

export const MAX_STOCK_CHANGE = 10_000;
export const MAX_NOTE_LENGTH = 500;

export const stockChangeFields = {
  card_id: CardId.describe('Internal card id from search_cards.'),
  quantity: z.number().int().min(1).max(MAX_STOCK_CHANGE).describe('Number of copies.'),
  note: z
    .string()
    .trim()
    .max(MAX_NOTE_LENGTH)
    .optional()
    .describe('Free-text note stored with the movement.'),
};

/** The note to store: missing or blank (whitespace only, trimmed by the schema) becomes null. */
export function noteOrNull(note: string | undefined): string | null {
  return note === undefined || note === '' ? null : note;
}

// Sample inventory for demos and tests: real card names, set codes and collector numbers, no
// customer data. scryfall_id stays null on purpose (no invented ids): price_lookup resolves
// these cards by set + collector number.
//
// Collector numbers checked on 2026-12-14: MTG against the Scryfall API (/cards/named with
// set), Pokémon against the TCGdex API (set base1), One Piece against optcgapi.com (set OP-01).
import type { Condition, Finish } from '../domain/schemas.ts';
import type { NewCard } from './types.ts';

export interface SeedCard extends Omit<
  NewCard,
  'language' | 'condition' | 'finish' | 'scryfall_id' | 'min_stock'
> {
  /** Defaults to 'en'. */
  language?: string;
  /** Defaults to 'NM'. */
  condition?: Condition;
  /** Defaults to 'nonfoil'. */
  finish?: Finish;
  /** Defaults to null (the configured default minimum applies). */
  min_stock?: number | null;
  quantity: number;
}

const MTG_SETS = {
  m10: 'Magic 2010',
  m11: 'Magic 2011',
  m12: 'Magic 2012',
  m19: 'Core Set 2019',
  m20: 'Core Set 2020',
  m21: 'Core Set 2021',
  '10e': 'Tenth Edition',
  ori: 'Magic Origins',
  dom: 'Dominaria',
  mh2: 'Modern Horizons 2',
  sta: 'Strixhaven Mystical Archive',
  '2xm': 'Double Masters',
  cmr: 'Commander Legends',
  cmm: 'Commander Masters',
  j22: 'Jumpstart 2022',
  rvr: 'Ravnica Remastered',
} as const;

type MtgSet = keyof typeof MTG_SETS;

function mtg(
  name: string,
  set: MtgSet,
  collectorNumber: string,
  rarity: string,
  quantity: number,
  priceCents: number | null,
  extra: Partial<SeedCard> = {},
): SeedCard {
  return {
    game: 'mtg',
    name,
    set_code: set,
    set_name: MTG_SETS[set],
    collector_number: collectorNumber,
    rarity,
    quantity,
    price_cents: priceCents,
    ...extra,
  };
}

function pokemon(
  name: string,
  collectorNumber: string,
  rarity: string,
  quantity: number,
  priceCents: number | null,
  extra: Partial<SeedCard> = {},
): SeedCard {
  return {
    game: 'pokemon',
    name,
    set_code: 'base1',
    set_name: 'Base Set',
    collector_number: collectorNumber,
    rarity,
    quantity,
    price_cents: priceCents,
    ...extra,
  };
}

function onePiece(
  name: string,
  collectorNumber: string,
  rarity: string,
  quantity: number,
  priceCents: number | null,
  extra: Partial<SeedCard> = {},
): SeedCard {
  return {
    game: 'onepiece',
    name,
    set_code: 'OP01',
    set_name: 'Romance Dawn',
    collector_number: collectorNumber,
    rarity,
    quantity,
    price_cents: priceCents,
    ...extra,
  };
}

/**
 * 50 cards: 30 Magic, 10 Pokémon, 10 One Piece. With the default minimum of 4, ten are low on
 * stock: four at zero (Demonic Tutor, Rhystic Study, Charizard, Shanks) and six below their
 * minimum (Lightning Bolt, Sol Ring, Swords to Plowshares foil, Command Tower, Pikachu,
 * Roronoa Zoro leader).
 */
export const SEED_CARDS: readonly SeedCard[] = [
  // Magic: The Gathering
  mtg('Lightning Bolt', 'm10', '146', 'common', 3, 199, { min_stock: 8 }),
  mtg('Counterspell', 'mh2', '267', 'uncommon', 12, 249, { min_stock: 6 }),
  mtg('Counterspell', 'mh2', '267', 'uncommon', 4, 899, { finish: 'etched' }),
  mtg('Llanowar Elves', 'dom', '168', 'common', 15, 35),
  mtg('Llanowar Elves', 'dom', '168', 'common', 5, 30, { language: 'de' }),
  mtg('Sol Ring', 'cmr', '472', 'uncommon', 2, 199),
  mtg('Swords to Plowshares', 'sta', '10', 'rare', 6, 599),
  mtg('Swords to Plowshares', 'sta', '10', 'rare', 1, 1499, { finish: 'foil' }),
  mtg('Dark Ritual', 'sta', '26', 'rare', 4, 1199),
  mtg('Brainstorm', 'sta', '13', 'rare', 5, 899, { finish: 'foil' }),
  mtg('Thoughtseize', '2xm', '109', 'rare', 4, 899),
  mtg('Path to Exile', '2xm', '25', 'uncommon', 9, 175),
  mtg('Birds of Paradise', 'm12', '165', 'rare', 4, 1299),
  mtg('Serra Angel', 'dom', '33', 'uncommon', 10, 25),
  mtg('Shivan Dragon', 'm10', '156', 'rare', 5, 99, { condition: 'LP' }),
  mtg('Giant Growth', 'm10', '184', 'common', 20, 15),
  mtg('Wrath of God', '10e', '61', 'rare', 4, 1099),
  mtg('Demonic Tutor', 'cmm', '150', 'mythic', 0, 6999, { min_stock: 2 }),
  mtg('Cultivate', 'm21', '177', 'uncommon', 8, 45),
  mtg('Arcane Signet', 'cmr', '297', 'uncommon', 6, 60),
  mtg('Command Tower', 'cmr', '350', 'common', 3, 30),
  mtg('Rhystic Study', 'j22', '114', 'rare', 0, 6999),
  mtg('Cyclonic Rift', 'rvr', '40', 'mythic', 4, 3799),
  mtg('Smothering Tithe', 'cmm', '57', 'mythic', 4, 5799),
  mtg('Fatal Push', '2xm', '93', 'uncommon', 7, 80),
  mtg('Opt', 'dom', '60', 'common', 10, 20, { min_stock: 0 }),
  mtg('Duress', 'm19', '94', 'common', 8, 25),
  mtg('Llanowar Wastes', 'ori', '248', 'rare', 4, null),
  mtg('Ponder', 'm12', '73', 'common', 6, 249),
  mtg('Preordain', 'm11', '70', 'common', 6, 99),
  // Pokémon
  pokemon('Alakazam', '1', 'rare holo', 4, 4500),
  pokemon('Blastoise', '2', 'rare holo', 4, 12000),
  pokemon('Chansey', '3', 'rare holo', 5, 3500),
  pokemon('Charizard', '4', 'rare holo', 0, 35000, { min_stock: 1 }),
  pokemon('Mewtwo', '10', 'rare holo', 4, 4000),
  pokemon('Zapdos', '16', 'rare holo', 6, 3000),
  pokemon('Bulbasaur', '44', 'common', 12, 300),
  pokemon('Charmander', '46', 'common', 9, 800),
  pokemon('Pikachu', '58', 'common', 1, 900, { condition: 'MP' }),
  pokemon('Squirtle', '63', 'common', 10, 500),
  // One Piece Card Game
  onePiece('Roronoa Zoro', 'OP01-001', 'leader', 2, 150),
  onePiece('Monkey.D.Luffy', 'OP01-003', 'leader', 6, 200),
  onePiece('Sanji', 'OP01-013', 'rare', 8, 50),
  onePiece('Nami', 'OP01-016', 'rare', 8, 75),
  onePiece('Monkey.D.Luffy', 'OP01-024', 'super rare', 4, 800),
  onePiece('Roronoa Zoro', 'OP01-025', 'super rare', 5, 1200),
  onePiece('Trafalgar Law', 'OP01-047', 'super rare', 4, 600),
  onePiece('Boa Hancock', 'OP01-078', 'super rare', 4, 700),
  onePiece('Shanks', 'OP01-120', 'secret rare', 0, 9000),
  onePiece('Yamato', 'OP01-121', 'secret rare', 4, null),
];

// The only module that calls DatabaseSync#prepare (a lint rule enforces it). It exists because
// node:sqlite silently binds `undefined` as NULL, and also binds NULL for any placeholder that
// gets no value at all (checked on Node 26.15.0, decision D8). Both hide bugs such as a
// misspelled field, so they are turned into errors here.
import type {
  DatabaseSync,
  SQLInputValue,
  SQLOutputValue,
  StatementResultingChanges,
} from 'node:sqlite';

export interface Statement<Row extends object> {
  run(...params: SQLInputValue[]): StatementResultingChanges;
  get(...params: SQLInputValue[]): Row | undefined;
  all(...params: SQLInputValue[]): Row[];
}

const PLACEHOLDER = '?';
const QUOTE_CHARACTERS = new Set(["'", '"']);

/**
 * Counts `?` placeholders outside quoted literals and identifiers. Only anonymous `?` is
 * supported: numbered (`?1`) and named (`:name`) parameters are not used in this project.
 */
export function countPlaceholders(sql: string): number {
  let count = 0;
  let openQuote: string | null = null;
  for (const character of sql) {
    if (openQuote !== null) {
      // A doubled quote ('it''s') closes and reopens, which this toggle handles correctly.
      if (character === openQuote) {
        openQuote = null;
      }
    } else if (QUOTE_CHARACTERS.has(character)) {
      openQuote = character;
    } else if (character === PLACEHOLDER) {
      count += 1;
    }
  }
  return count;
}

function checkParams(sql: string, expectedCount: number, params: readonly unknown[]): void {
  const undefinedIndex = params.findIndex((param) => param === undefined);
  if (undefinedIndex !== -1) {
    throw new TypeError(
      `Cannot bind undefined to SQL parameter ${undefinedIndex + 1}; use null for missing values. SQL: ${sql}`,
    );
  }
  if (params.length !== expectedCount) {
    throw new TypeError(
      `SQL expects ${expectedCount} parameters but got ${params.length}. SQL: ${sql}`,
    );
  }
}

/**
 * Prepares `sql` once and returns a statement whose methods check their parameters first.
 * `Row` is the caller's promise about the result shape: the one unchecked cast lives here.
 * Note that node:sqlite rows have a null prototype; mappers build plain objects from them.
 */
export function prepare<Row extends object = Record<string, SQLOutputValue>>(
  db: DatabaseSync,
  sql: string,
): Statement<Row> {
  const statement = db.prepare(sql);
  const expectedCount = countPlaceholders(sql);
  return {
    run(...params) {
      checkParams(sql, expectedCount, params);
      return statement.run(...params);
    },
    get(...params) {
      checkParams(sql, expectedCount, params);
      return statement.get(...params) as Row | undefined;
    },
    all(...params) {
      checkParams(sql, expectedCount, params);
      return statement.all(...params) as Row[];
    },
  };
}

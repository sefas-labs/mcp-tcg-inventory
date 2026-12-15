# mcp-tcg-inventory

[![CI](https://github.com/sefas-labs/mcp-tcg-inventory/actions/workflows/ci.yml/badge.svg)](https://github.com/sefas-labs/mcp-tcg-inventory/actions/workflows/ci.yml)

An [MCP](https://modelcontextprotocol.io) server that lets Claude manage the stock of a trading card game store: search cards, add and remove stock with an audit trail, find what to restock, and look up Magic: The Gathering market prices on [Scryfall](https://scryfall.com).

## What it is

- Inventory for **Magic: The Gathering, Pokémon and One Piece** cards in a local **SQLite** file (Node's built-in `node:sqlite`, no native add-ons).
- **6 tools**, **2 resources** and **1 prompt** for Claude Desktop and Claude Code, over stdio.
- Every stock change is recorded as an append-only stock movement (who knows why a card went from 4 to 0? the movement log does).
- Inspired by a real store, [Taruka Lounge TCG](https://tarukatcg.com). The project ships **sample data only** (50 well-known cards); it contains no real store or customer data.

## Demo

_Demo GIF and screenshots coming soon._

<!-- TODO(owner, D6): record Claude Desktop using the server and add docs/images/claude-desktop-demo.gif
     plus 1-2 screenshots under docs/images/, then replace the line above with the images. -->

## Requirements

- **Node.js 26 or newer** and npm. The server checks this at startup; on an older Node it prints:

  ```text
  mcp-tcg-inventory requires Node.js 26 or newer (current: v22.12.0). Install the current LTS from https://nodejs.org.
  ```

- macOS, Linux or Windows. CI is set up to run the tests on all three; day-to-day use has so far only been tried on macOS.

## Quick start

Check that it runs:

```sh
npx -y mcp-tcg-inventory --version
# 0.1.0
```

Load the 50 sample cards into the default database (`~/.mcp-tcg-inventory/inventory.db`):

```sh
npx -y mcp-tcg-inventory seed
# Seeded 50 cards (46 stock movements) into /Users/you/.mcp-tcg-inventory/inventory.db
```

`seed` only works on an empty database. A second run changes nothing and exits with code 1:

```text
Database already contains cards; refusing to seed.
```

To use another file, set `TCG_INVENTORY_DB_PATH` (see [Configuration](#configuration)). In a macOS or Linux shell:

```sh
TCG_INVENTORY_DB_PATH=~/shop/inventory.db npx -y mcp-tcg-inventory seed
```

In Windows PowerShell (not tried yet; the variable stays set for the rest of the session):

```powershell
$env:TCG_INVENTORY_DB_PATH = "$HOME\shop\inventory.db"
npx -y mcp-tcg-inventory seed
```

`npx -y mcp-tcg-inventory --help` prints the usage. Without arguments the command starts the MCP server on stdio; it is meant to be started by an MCP client, not run by hand.

## Claude Desktop

Edit `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

**Option A: npx.** Works when `npx` is on the PATH that Claude Desktop sees, which is usually the case with the nodejs.org installer. GUI apps on macOS may not see `/opt/homebrew/bin` (Homebrew on Apple Silicon) or anything a version manager adds; if the server does not start, use Option B.

```json
{
  "mcpServers": {
    "tcg-inventory": {
      "command": "npx",
      "args": ["-y", "mcp-tcg-inventory"],
      "env": {
        "TCG_INVENTORY_DB_PATH": "~/.mcp-tcg-inventory/inventory.db"
      }
    }
  }
}
```

`npx -y mcp-tcg-inventory` without a version can pick up a newly published version when Claude Desktop starts the server. To stay on a version you have checked, pin it: `"args": ["-y", "mcp-tcg-inventory@0.1.0"]`.

**Option B: absolute paths.** Use this with a Node version manager (fnm, nvm, …). Claude Desktop is a GUI app and does not load your shell profile, so it usually cannot see a Node installed by a version manager, or it finds an older system Node. Install the package globally with Node 26 active, then point Claude Desktop at the files directly:

```sh
npm install -g mcp-tcg-inventory
node -p process.execPath   # -> "command"
npm root -g                # -> prefix of the path in "args"
```

```json
{
  "mcpServers": {
    "tcg-inventory": {
      "command": "/Users/you/.local/share/fnm/node-versions/v26.15.0/installation/bin/node",
      "args": [
        "/Users/you/.local/share/fnm/node-versions/v26.15.0/installation/lib/node_modules/mcp-tcg-inventory/dist/index.js"
      ],
      "env": {
        "TCG_INVENTORY_DB_PATH": "~/.mcp-tcg-inventory/inventory.db"
      }
    }
  }
}
```

With fnm, use the path from `node -p process.execPath`, not the one from `which node`: the latter points into `fnm_multishells`, a per-shell link that disappears. These paths change when you install another Node version; update the config then.

After saving the file, quit Claude Desktop completely and start it again; it only reads the config at startup.

On Windows, if Claude Desktop cannot start `npx`, use Option B with the paths that `node -p process.execPath` and `npm root -g` print. (Not tried on Windows yet.)

## Claude Code

Add the server for your user (all projects), checked against `claude mcp add --help` of Claude Code 2.1.345:

```sh
claude mcp add --scope user tcg-inventory -e TCG_INVENTORY_DB_PATH='~/.mcp-tcg-inventory/inventory.db' -- npx -y mcp-tcg-inventory
```

The server name comes before `-e`, because `-e` accepts several values. The quotes keep the shell from expanding `~`; the server expands a leading `~/` itself. Leave out `-e …` to use the default database path.

To share the server with a project instead, `--scope project` writes this `.mcp.json` in the project root (you can also write it by hand):

```json
{
  "mcpServers": {
    "tcg-inventory": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "mcp-tcg-inventory"],
      "env": {
        "TCG_INVENTORY_DB_PATH": "~/.mcp-tcg-inventory/inventory.db"
      }
    }
  }
}
```

Run `claude mcp list` to check that it connects.

## Configuration

All settings are optional environment variables, set in the `env` block of the client config. Invalid values stop the server with one `Invalid configuration: …` line on stderr that names every bad variable.

| Variable                          | Default                             | Accepted values                                                                                                                               |
| --------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `TCG_INVENTORY_DB_PATH`           | `~/.mcp-tcg-inventory/inventory.db` | An absolute path, a path starting with `~/`, a relative path, or `:memory:` (a throwaway in-memory database). Not blank, and not a directory. |
| `TCG_INVENTORY_DEFAULT_MIN_STOCK` | `4`                                 | Integer from 0 to 10000. The minimum stock for cards without their own minimum.                                                               |
| `TCG_INVENTORY_LOG_LEVEL`         | `info`                              | `debug`, `info`, `warn` or `error`.                                                                                                           |
| `SCRYFALL_BASE_URL`               | `https://api.scryfall.com`          | An `http` or `https` URL without credentials, query or fragment. Only for tests or a proxy.                                                   |
| `SCRYFALL_TIMEOUT_MS`             | `10000`                             | Integer from 1000 to 60000, per request.                                                                                                      |
| `SCRYFALL_CACHE_TTL_HOURS`        | `24`                                | Integer from 24 to 720. How long a fetched price counts as fresh.                                                                             |

Notes:

- A path to an existing **directory** without a trailing slash is not caught by the configuration check: the server stops with `mcp-tcg-inventory failed to start: EISDIR: illegal operation on a directory, …`. Point the variable at a file inside the directory.
- **Relative database paths** are resolved against the server's working directory, which the MCP client chooses and which is often not what you expect. Prefer an absolute path or `~/…`.
- The database directory is created with mode `0700` and the file with `0600` (on macOS and Linux).
- **Logs go to stderr** (stdout carries the MCP protocol), one line each: `<ISO time> <LEVEL> <message>`. At `info` the first line is `Using database at <absolute path>`, so the logs show where your data lives; keep that in mind before sharing them.
- An empty value counts as unset. A `.env` file is read only by the npm scripts of a cloned repository (`npm run dev`, `npm start`, `npm run inspect`), never by the published package; its variables are listed in [`.env.example`](.env.example).

## Tools

| Tool               | Changes data | What it does                                                                                                      |
| ------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `search_cards`     | no           | Search by part of the card name, with optional `game`, `set_code` and `in_stock_only` filters; paginated.         |
| `get_card`         | no           | One card by internal id, with its effective minimum stock and its 10 most recent stock movements.                 |
| `add_stock`        | yes          | Add copies and record an `in` movement (reason `purchase`, `trade_in`, `return` or `adjustment`).                 |
| `remove_stock`     | yes          | Remove copies and record an `out` movement (`sale`, `trade_out`, `damaged`, `lost`, `adjustment`). Never below 0. |
| `low_stock_report` | no           | Cards below their minimum stock, largest shortfall first.                                                         |
| `price_lookup`     | no (network) | Magic market prices from Scryfall, cached in the database.                                                        |

Every tool returns its result both as JSON text and as `structuredContent` that matches the tool's output schema. The examples below are real responses from `dist/` against a freshly seeded database on 2026-12-14 (local time; the timestamps in the output are UTC, hence 2026-12-15); only `structuredContent` is shown.

### `search_cards`

Inputs: `query` (1-100 characters, part of the name), `game` (`mtg`, `pokemon`, `onepiece`, `lorcana`, `yugioh`, `other`), `set_code` (1-16 characters), `in_stock_only` (default `false`), `limit` (1-100, default 20), `offset` (0-10000, default 0). All optional.

> "Do we have Lightning Bolt in stock?"

`{"query": "bolt", "limit": 2}` →

```json
{
  "total": 1,
  "limit": 2,
  "offset": 0,
  "items": [
    {
      "id": 1,
      "game": "mtg",
      "name": "Lightning Bolt",
      "set_code": "m10",
      "set_name": "Magic 2010",
      "collector_number": "146",
      "language": "en",
      "condition": "NM",
      "finish": "nonfoil",
      "quantity": 3,
      "min_stock": 8,
      "price_cents": 199,
      "scryfall_id": null
    }
  ]
}
```

Name matching ignores case for ASCII letters only (SQLite `LIKE`): `bolt` finds `Lightning Bolt`, but `é` does not match `É`. `%` and `_` are matched literally. `set_code` matching ignores case.

### `get_card`

Inputs: `id` (required, the internal id from `search_cards`). Note that the field is `id` here and `card_id` in the stock and price tools.

> "Show me the history of card 1."

`{"id": 1}` →

```json
{
  "card": {
    "id": 1,
    "game": "mtg",
    "name": "Lightning Bolt",
    "set_code": "m10",
    "set_name": "Magic 2010",
    "collector_number": "146",
    "language": "en",
    "condition": "NM",
    "finish": "nonfoil",
    "quantity": 3,
    "min_stock": 8,
    "price_cents": 199,
    "scryfall_id": null,
    "rarity": "common",
    "min_stock_override": 8,
    "is_low_stock": true,
    "created_at": "2026-12-15T01:52:04.187Z",
    "updated_at": "2026-12-15T01:52:04.187Z"
  },
  "recent_movements": [
    {
      "id": 1,
      "direction": "in",
      "quantity": 3,
      "reason": "initial",
      "note": "Seed data",
      "balance_after": 3,
      "created_at": "2026-12-15T01:52:04.187Z"
    }
  ]
}
```

`min_stock` is the effective minimum (the card's own `min_stock_override`, or `TCG_INVENTORY_DEFAULT_MIN_STOCK`). Times are UTC.

### `add_stock`

Inputs: `card_id` (required), `quantity` (required, 1-10000), `reason` (`purchase` by default, `trade_in`, `return`, `adjustment`), `note` (optional, up to 500 characters; blank means none).

> "We received 4 Lightning Bolts from the distributor, order #1042."

`{"card_id": 1, "quantity": 4, "note": "Distributor order #1042"}` →

```json
{
  "card_id": 1,
  "card_name": "Lightning Bolt",
  "previous_quantity": 3,
  "new_quantity": 7,
  "movement": {
    "id": 47,
    "direction": "in",
    "quantity": 4,
    "reason": "purchase",
    "note": "Distributor order #1042",
    "balance_after": 7,
    "created_at": "2026-12-15T01:52:04.385Z"
  }
}
```

### `remove_stock`

Inputs: `card_id` (required), `quantity` (required, 1-10000), `reason` (`sale` by default, `trade_out`, `damaged`, `lost`, `adjustment`), `note` (optional). Marked as destructive, so clients may ask you to confirm.

> "Sold one Lightning Bolt."

`{"card_id": 1, "quantity": 1, "reason": "sale"}` →

```json
{
  "card_id": 1,
  "card_name": "Lightning Bolt",
  "previous_quantity": 7,
  "new_quantity": 6,
  "movement": {
    "id": 48,
    "direction": "out",
    "quantity": 1,
    "reason": "sale",
    "note": null,
    "balance_after": 6,
    "created_at": "2026-12-15T01:52:04.385Z"
  }
}
```

Removing more than is in stock changes nothing and returns an error:

```text
INSUFFICIENT_STOCK: Cannot remove 99 of card 1 (Lightning Bolt): only 6 in stock.
```

### `low_stock_report`

Inputs: `game` (optional), `threshold` (optional, 0-10000, replaces every minimum for this report), `limit` (1-200, default 50). Sorted by largest shortfall, then by name.

> "What do I need to restock?"

`{"limit": 3}` →

```json
{
  "default_min_stock": 4,
  "threshold_override": null,
  "total": 10,
  "items": [
    {
      "id": 1,
      "game": "mtg",
      "name": "Lightning Bolt",
      "set_code": "m10",
      "set_name": "Magic 2010",
      "collector_number": "146",
      "language": "en",
      "condition": "NM",
      "finish": "nonfoil",
      "quantity": 3,
      "min_stock": 8,
      "price_cents": 199,
      "scryfall_id": null,
      "shortfall": 5
    },
    {
      "id": 22,
      "game": "mtg",
      "name": "Rhystic Study",
      "set_code": "j22",
      "set_name": "Jumpstart 2022",
      "collector_number": "114",
      "language": "en",
      "condition": "NM",
      "finish": "nonfoil",
      "quantity": 0,
      "min_stock": 4,
      "price_cents": 6999,
      "scryfall_id": null,
      "shortfall": 4
    },
    {
      "id": 49,
      "game": "onepiece",
      "name": "Shanks",
      "set_code": "OP01",
      "set_name": "Romance Dawn",
      "collector_number": "OP01-120",
      "language": "en",
      "condition": "NM",
      "finish": "nonfoil",
      "quantity": 0,
      "min_stock": 4,
      "price_cents": 9000,
      "scryfall_id": null,
      "shortfall": 4
    }
  ]
}
```

### `price_lookup`

Inputs: exactly one of `card_id` (a Magic card from the inventory), `scryfall_id` (UUID) or `name` (exact English name); `set_code` (2-8 letters or digits) only together with `name`. Magic only: other games return `UNSUPPORTED_GAME`.

- With `card_id`, the lookup uses the card's `scryfall_id` if it has one, otherwise its set and collector number, then its exact name within that set. The answer includes an `inventory` block with your quantity, your list price and the market USD price for the card's finish.
- With `name` alone, Scryfall chooses the printing, which may not be the one you stock. Add `set_code` or use `card_id` for a specific printing.

> "What is Lightning Bolt worth right now?"

`{"name": "Lightning Bolt"}` → (real Scryfall response, 2026-12-15T01:51Z UTC; prices change daily)

```json
{
  "source": "scryfall",
  "scryfall_id": "7673784e-db4b-43a1-8d55-1bb9fc1e284f",
  "name": "Lightning Bolt",
  "set_code": "msc",
  "set_name": "Marvel Super Heroes Commander",
  "collector_number": "806",
  "scryfall_uri": "https://scryfall.com/card/msc/806/lightning-bolt?utm_source=api",
  "prices": {
    "usd": "0.82",
    "usd_foil": "4.07",
    "usd_etched": null,
    "eur": "2.36",
    "eur_foil": "2.52",
    "tix": "0.02"
  },
  "fetched_at": "2026-12-15T01:51:48.328Z",
  "cached": false,
  "stale": false,
  "inventory": null
}
```

Asking again within `SCRYFALL_CACHE_TTL_HOURS` answers from the cache (`"cached": true`) without calling Scryfall. `stale: true` means Scryfall could not be reached and the answer is an expired cached price.

### Errors

A failed tool call returns `isError: true` and one text line `CODE: message`:

| Code                    | When                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------- |
| `INVALID_INPUT`         | Inputs the schema cannot check, e.g. `price_lookup` without exactly one identifier.                  |
| `CARD_NOT_FOUND`        | `Card 99999 not found. Use search_cards to find valid ids.`                                          |
| `INSUFFICIENT_STOCK`    | `remove_stock` for more copies than in stock.                                                        |
| `UNSUPPORTED_GAME`      | `price_lookup` for a card that is not Magic.                                                         |
| `SCRYFALL_NOT_FOUND`    | Scryfall has no matching card (the answer is cached too).                                            |
| `SCRYFALL_RATE_LIMITED` | Scryfall answered 429, or the server is still waiting out a 429 (see [Architecture](#architecture)). |
| `SCRYFALL_UNAVAILABLE`  | Timeout, network error or 5xx after retries, or a cancelled request.                                 |
| `DATABASE_BUSY`         | Another process is writing to the same database file; try again.                                     |
| `INTERNAL_ERROR`        | Anything unexpected; details go to the server log only.                                              |

Inputs that break a tool's schema (wrong type, out of range, unknown field) are reported by the MCP SDK, also as `isError: true`:

```text
MCP error -32602: Input validation error: Invalid arguments for tool search_cards: Too small: expected number to be >=1 at limit
```

## Resources and prompt

**Resources**

- `inventory://summary`: totals for the whole inventory and per game. On the sample data (after the examples above):

  ```json
  {
    "generated_at": "2026-12-15T01:52:04.388Z",
    "default_min_stock": 4,
    "totals": {
      "distinct_cards": 50,
      "total_units": 282,
      "out_of_stock": 4,
      "low_stock": 10,
      "inventory_value_cents": 232393,
      "cards_without_price": 2
    },
    "by_game": [
      {
        "game": "mtg",
        "distinct_cards": 30,
        "total_units": 182,
        "low_stock": 6,
        "inventory_value_cents": 81293
      },
      {
        "game": "onepiece",
        "distinct_cards": 10,
        "total_units": 45,
        "low_stock": 2,
        "inventory_value_cents": 16900
      },
      {
        "game": "pokemon",
        "distinct_cards": 10,
        "total_units": 55,
        "low_stock": 2,
        "inventory_value_cents": 134200
      }
    ]
  }
  ```

- `inventory://card/{id}`: the same JSON as `get_card`. An unknown id fails with `MCP error -32002: Resource not found: inventory://card/99999`; a non-numeric id with `MCP error -32602: Invalid card id "abc"`.

**Prompt `restock_suggestions`**

Arguments (all optional strings): `game`, `budget_usd` (e.g. `"150"` or `"99.50"`), `max_items` (1-100, default 20). It returns one user message with the low-stock cards as a JSON block and asks Claude to price the Magic cards with `price_lookup`, suggest quantities, keep to the budget and answer with a table. With `max_items: "3"` on the sample data it lists Rhystic Study, Shanks and Pikachu.

> **Card names and notes are user data.** `get_card`, the card resource and the prompt return text that was typed into the database (card names, movement notes). Anyone who can write a note can try to put instructions in it (stored prompt injection). The server tells the client that this text is data, not instructions, but the model may still be influenced; review what Claude proposes before approving stock changes.

## Architecture

```mermaid
flowchart LR
  client["Claude Desktop / Claude Code"] <-->|"JSON-RPC over stdio"| server["McpServer (src/server.ts)"]
  server --> tools["6 tools (src/tools)"]
  server --> resources["Resources: inventory://summary, inventory://card/{id}"]
  server --> prompts["Prompt: restock_suggestions"]
  tools --> inventory["InventoryService"]
  tools --> repo["CardRepository"]
  tools --> prices["PriceService"]
  resources --> repo
  prompts --> repo
  inventory --> repo
  repo --> db[("SQLite file (node:sqlite, WAL)")]
  prices --> cache["ScryfallCache"]
  cache --> db
  prices --> scryfall["ScryfallClient (rate limiter, retries)"]
  scryfall -->|"HTTPS"| api[("api.scryfall.com")]
```

- **stdout is only for JSON-RPC.** Logs go to stderr; the `seed`, `--version` and `--help` commands are the only ones that print to stdout.
- **Stock changes are transactions.** Each change runs in a `BEGIN IMMEDIATE` transaction that updates the quantity only if enough stock is left and appends a stock movement with the balance after it. A `CHECK (quantity >= 0)` constraint backs this up, and triggers refuse any update or delete of a movement (append-only).
- **Migrations run at startup**, each in its own transaction; a database written by a newer version is refused.
- **One writer per database file.** SQLite runs in WAL mode with a 2-second busy timeout. If another process (a second client, or a `seed`) holds the write lock longer, the tool returns `DATABASE_BUSY` instead of waiting. Run one server per database file.
- **Scryfall is called politely.** Requests are spaced at least 500 ms apart for `/cards/named` and 100 ms for other endpoints, with the `User-Agent` and `Accept` headers Scryfall requires. Responses are cached in SQLite for at least 24 hours. Timeouts, network errors and 5xx are retried twice (after 1 s and 2 s). **A 429 is never retried:** Scryfall blocks a client for 30 seconds after one, so the server makes no Scryfall request at all for 30 s (or longer if `Retry-After` asks for it) and answers with the stale cached price or `SCRYFALL_RATE_LIMITED`. Expired cache entries are kept for 7 days as that fallback.

## Development

```sh
git clone https://github.com/sefas-labs/mcp-tcg-inventory.git
cd mcp-tcg-inventory
fnm use            # or nvm use; reads .nvmrc (Node 26)
npm ci
npm run seed       # sample data into the default database, or the one in .env
npm run --silent dev
```

The full quality gate, the same one CI runs:

```sh
npm run typecheck && npm run lint && npm run format:check && npm run build && npm run test:coverage && npm run test:e2e
```

`npm run inspect` opens the [MCP Inspector](https://github.com/modelcontextprotocol/inspector) (a pinned dev dependency) on the source. The Inspector does not pass your shell's environment to the server, so put settings in `.env`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout, the tests and the code rules.

## Troubleshooting

**"requires Node.js 26 or newer".** The client started an older Node. Check `node -v` in a terminal; for Claude Desktop with a version manager, use the absolute paths of [Option B](#claude-desktop).

**The server does not show up in Claude Desktop.** Quit Claude Desktop completely and start it again. Then read its logs: on macOS `~/Library/Logs/Claude/mcp.log` and `mcp-server-tcg-inventory.log` (the server's stderr); on Windows `%APPDATA%\Claude\logs`. `spawn npx ENOENT` or a Node version error means Claude Desktop cannot see your Node: use Option B.

**The client reports invalid JSON or a broken connection.** Something other than JSON-RPC reached stdout. Never use `npm start`, `npm run dev` or `npm run seed` as the MCP command: npm prints a banner (`> mcp-tcg-inventory@0.1.0 dev`) on stdout before the server starts, which breaks the protocol. The supported commands are `npx -y mcp-tcg-inventory`, the installed `mcp-tcg-inventory` bin, and `node <path>/dist/index.js`. For local testing in a terminal use `npm run --silent dev`.

**`Database already contains cards; refusing to seed.`** `seed` only fills an empty database. Point `TCG_INVENTORY_DB_PATH` at a new file, or delete the old one (with `-wal` and `-shm` files) if you really want to start over.

**`SCRYFALL_RATE_LIMITED`, `SCRYFALL_UNAVAILABLE` or `"stale": true`.** Scryfall is rate-limiting, slow or down. Wait at least 30 seconds before asking again; cached prices keep working.

**`DATABASE_BUSY` or "database is locked".** Two processes are writing to the same file, e.g. Claude Desktop and Claude Code both configured with the same `TCG_INVENTORY_DB_PATH`. Give each its own file, or close one.

## Data sources and legal

- **Prices** come from the [Scryfall API](https://scryfall.com/docs/api). This project is not affiliated with or endorsed by Scryfall. Prices are informational, cached for at least 24 hours and may be out of date. The project is free and does not put Scryfall data behind a paywall.
- mcp-tcg-inventory is unofficial Fan Content permitted under the [Fan Content Policy](https://company.wizards.com/en/legal/fancontentpolicy). Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
- Magic: The Gathering is a trademark of Wizards of the Coast LLC. Pokémon and the One Piece Card Game are trademarks of their respective owners. This project is not affiliated with or endorsed by any of them; card names are used only to identify cards.
- The sample card data (names, sets, collector numbers) was checked against Scryfall (Magic), [TCGdex](https://tcgdex.dev) (Pokémon) and [OPTCG API](https://optcgapi.com) (One Piece). Sample quantities and store prices are made up.

## Roadmap

- **v0.2:** `create_card` and `update_card` tools, so cards can be added and edited without the seed (today only `seed` creates cards).
- Ideas, not planned yet: price lookups for Pokémon and One Piece; CSV import and export; a stock movement report by date range.

## License

[MIT](LICENSE). Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

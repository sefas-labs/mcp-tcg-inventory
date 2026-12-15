# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-14

### Added

- MCP server over stdio for a trading card game store inventory (Magic: The Gathering, Pokémon, One Piece), for Claude Desktop and Claude Code.
- Six tools: `search_cards`, `get_card`, `add_stock`, `remove_stock`, `low_stock_report` and `price_lookup`, with strict input schemas, output schemas and tool annotations.
- Resources `inventory://summary` and `inventory://card/{id}`, and the `restock_suggestions` prompt.
- `seed` command that loads 50 sample cards (30 Magic, 10 Pokémon, 10 One Piece) into an empty database.
- SQLite storage with Node's built-in `node:sqlite`: WAL mode, versioned migrations at startup, stock changes in `BEGIN IMMEDIATE` transactions and an append-only stock movement log.
- Magic price lookup on Scryfall with per-endpoint rate limiting, a SQLite cache (24 hours by default), retries for timeouts and server errors, no retry on 429 with a 30-second pause, and a stale-price fallback.
- Configuration through environment variables (`TCG_INVENTORY_DB_PATH`, `TCG_INVENTORY_DEFAULT_MIN_STOCK`, `TCG_INVENTORY_LOG_LEVEL`, `SCRYFALL_BASE_URL`, `SCRYFALL_TIMEOUT_MS`, `SCRYFALL_CACHE_TTL_HOURS`), validated at startup.
- `DATABASE_BUSY` error when another process holds the database write lock.
- CI on Linux, macOS and Windows with a coverage gate and end-to-end tests against the built package.

[Unreleased]: https://github.com/sefas-labs/mcp-tcg-inventory/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/sefas-labs/mcp-tcg-inventory/releases/tag/v0.1.0

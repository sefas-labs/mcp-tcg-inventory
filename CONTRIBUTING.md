# Contributing

Thanks for helping. This guide covers setup, the quality gate, the tests and the rules the code follows. For user documentation see the [README](README.md); for releases see [RELEASING.md](RELEASING.md).

## Prerequisites

- Node.js 26 (the version in `.nvmrc`). With fnm: `fnm use`; with nvm: `nvm use`.
- npm (comes with Node).

## Setup

```sh
git clone https://github.com/sefas-labs/mcp-tcg-inventory.git
cd mcp-tcg-inventory
fnm use
npm ci
cp .env.example .env   # optional: settings for the npm scripts below
npm run seed           # optional: 50 sample cards
```

## Scripts

| Script                  | What it does                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `npm run --silent dev`  | Runs the server from `src/` (Node strips the TypeScript types), reading `.env` if present. |
| `npm run seed`          | Loads the sample cards into the configured database (from `src/`, reads `.env`).           |
| `npm run inspect`       | Opens the pinned MCP Inspector on the server from `src/`. Settings must be in `.env`.      |
| `npm run build`         | Deletes `dist/` and compiles `src/` into it.                                               |
| `npm start`             | Runs the compiled `dist/index.js`, reading `.env` if present.                              |
| `npm run typecheck`     | `tsc` over `src/`, `test/` and the Vitest configs.                                         |
| `npm run lint`          | ESLint with type-aware rules.                                                              |
| `npm run format`        | Prettier, writing changes (`format:check` only checks).                                    |
| `npm test`              | Unit and integration tests.                                                                |
| `npm run test:coverage` | The same with the coverage thresholds enforced.                                            |
| `npm run test:e2e`      | Builds, then runs the end-to-end tests against `dist/`.                                    |

The full gate, run by CI and by `prepublishOnly`:

```sh
npm run typecheck && npm run lint && npm run format:check && npm run build && npm run test:coverage && npm run test:e2e
```

Use `npm run --silent dev` (not `npm run dev`) when you pipe JSON-RPC into the server: without `--silent`, npm prints a banner on stdout that breaks the protocol. Never configure an MCP client with an npm script.

## Tests

- `test/unit/` tests one module at a time; `test/integration/` tests the MCP server through an in-memory client (`test/helpers/server.ts`) and the real entry point in child processes (`test/helpers/spawn-entry.ts`); `test/e2e/` runs the built `dist/` and checks the npm package file list.
- **No real network.** `test/setup.ts` replaces the global `fetch` with one that fails. Scryfall tests inject `test/helpers/fake-fetch.ts` with recorded fixtures; child processes get `SCRYFALL_BASE_URL=http://127.0.0.1:9` so a stray lookup fails fast.
- **Temporary files** go in `mkdtemp` directories under the OS temp dir. Close every database before deleting its directory, and delete with `rmSync(dir, { recursive: true, force: true, maxRetries: 5 })` (Windows keeps files locked briefly).
- Tests that send POSIX signals are skipped on Windows; path assertions accept `/` and `\`.
- **Coverage thresholds** (`vitest.config.ts`): 80% lines, functions and statements and 75% branches overall; 85% for every metric in `src/tools/**`. `npm run test:coverage` fails below them.

## Code rules

- ESM with explicit `.ts` extensions in relative imports; the build rewrites them to `.js`.
- Only erasable TypeScript syntax (`erasableSyntaxOnly`): no enums, namespaces or parameter properties, so Node can run `src/` directly.
- Nothing may write to stdout while the server runs: it carries JSON-RPC. Use the logger (`src/logger.ts`, stderr); ESLint forbids `console`.
- Database access only through `prepare()` from `src/db/statement.ts`. It refuses `undefined` values and wrong parameter counts, which `node:sqlite` would otherwise bind as `NULL`. ESLint forbids `db.prepare` elsewhere.
- Every stock change goes through `InventoryService`, inside `withImmediateTransaction` (`src/db/transaction.ts`). Never update `cards.quantity` directly; movements are append-only.
- Expected failures are `AppError` with an `ErrorCode` from `src/errors.ts`; tool handlers are wrapped in `withToolErrors`, which turns them into `isError` results.
- Tool inputs are `z.strictObject` schemas with explicit bounds on every string and number.
- Descriptive names, named constants for limits and patterns, and comments that explain why.

### Adding a migration

Append a new entry to `MIGRATIONS` in `src/db/migrations.ts` with the next version number. Never edit a migration that has been released. Add a test in `test/unit/db/migrations.test.ts` that migrates a database created by the previous version.

### Adding a tool

1. Create `src/tools/<name>.ts` with a `register<Name>(server, ctx)` function: title, description, strict input schema, output schema and annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`).
2. Register it in `src/tools/index.ts`.
3. Add integration tests in `test/integration/tools/` for success, every error code and the input bounds.
4. Update the tool count and lists in the README, the e2e test (`test/e2e/dist.test.ts`) and the CHANGELOG.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:`.
- One logical change per pull request, with tests, and with the CHANGELOG `Unreleased` section updated for user-visible changes.
- CI must be green on Linux, macOS and Windows.

## Security

Please do not open public issues for security problems. Report them privately through [GitHub Security Advisories](https://github.com/sefas-labs/mcp-tcg-inventory/security/advisories/new).

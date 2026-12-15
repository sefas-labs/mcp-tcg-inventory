// Registered in vitest.config.ts: no test may reach the real network. Scryfall tests inject a
// fake fetch; anything that falls through to the global one fails loudly.
globalThis.fetch = () => Promise.reject(new Error('Unexpected real network call in tests'));

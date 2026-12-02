'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

global.sessionStorage = makeMemoryStorage();
global.localStorage = makeMemoryStorage();
global.UTDiningParser = require('../src/parser.js');
require('../src/api.js');
const Api = global.UTDiningApi;

test('runWithConcurrency bounds concurrent workers and preserves result order', async () => {
  const items = [10, 20, 30, 40, 50, 60, 70];
  let inFlight = 0;
  let maxInFlight = 0;

  const out = await Api.runWithConcurrency(
    items,
    3,
    async (val) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      return val * 2;
    }
  );

  assert.equal(maxInFlight <= 3, true);
  assert.equal(maxInFlight, 3);
  assert.deepEqual(out, [20, 40, 60, 80, 100, 120, 140]);
});

test('runWithConcurrency aborts cleanly when AbortController aborts', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => Api.runWithConcurrency([1, 2, 3], 3, async (x) => x, controller.signal),
    (err) => err && err.name === 'AbortError'
  );
});

test('fetchRestaurantsByGroup caches lists across calls and respects force=true', async () => {
  let fetchCount = 0;
  global.fetch = async () => {
    fetchCount += 1;
    return {
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => [{ id: 27, value: 'دانشکده-سلف علوم', HasError: false }]
    };
  };

  const first = await Api.fetchRestaurantsByGroup('3');
  const second = await Api.fetchRestaurantsByGroup('3');
  assert.equal(fetchCount, 1);
  assert.deepEqual(first, [{ id: '27', name: 'دانشکده-سلف علوم' }]);
  assert.deepEqual(second, first);

  await Api.fetchRestaurantsByGroup('3', { force: true });
  assert.equal(fetchCount, 2);
});

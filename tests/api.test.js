'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

global.sessionStorage = makeMemoryStorage();
global.localStorage = makeMemoryStorage();
global.DOMParser = class {
  parseFromString() {
    return {
      querySelectorAll: () => [],
      querySelector: () => null
    };
  }
};
global.UTDiningParser = require('../src/parser.js');
require('../src/api.js');
const Api = global.UTDiningApi;

test('buildGroupPayload and buildReservePayload use encrypted tokens vs legacy numeric IDs', () => {
  assert.deepEqual(Api.buildGroupPayload('zogfqz1SGMnz3IIZkyPy6P0gFlQRo0ueiJUeCi1'), {
    personGroupToken: 'zogfqz1SGMnz3IIZkyPy6P0gFlQRo0ueiJUeCi1'
  });
  assert.deepEqual(Api.buildGroupPayload('3'), { personGroupId: '3' });

  assert.deepEqual(Api.buildReservePayload('tokG12345', 'tokR67890'), {
    personGroupToken: 'tokG12345',
    restaurantToken: 'tokR67890',
    isKiosk: 'false'
  });
  assert.deepEqual(Api.buildReservePayload('3', '27'), {
    personGroupId: '3',
    restId: '27',
    isKiosk: 'false'
  });
});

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

test('fetchRestaurantsByGroup parses {Token, Name} and caches in memory per token', async () => {
  Api.clearMemoryCaches();
  let fetchCount = 0;
  let seenBody = '';
  global.fetch = async (_url, opts) => {
    fetchCount += 1;
    seenBody = opts.body;
    return {
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => [
        { Token: '9S3ulU8DE0zhCY_I43FIQ', Name: 'دانشکده-سلف علوم' },
        { Token: '4F8vUDZnHNBXZLSbrqggt', Name: 'دانشکده-سلف فیزیک' }
      ]
    };
  };

  const tok = 'zogfqz1SGMnz3IIZkyPy6P0gFlQRo0ueiJUeCi1';
  const first = await Api.fetchRestaurantsByGroup(tok);
  const second = await Api.fetchRestaurantsByGroup(tok);
  assert.equal(fetchCount, 1);
  assert.equal(seenBody, `personGroupToken=${tok}`);
  assert.deepEqual(first, [
    { id: '9S3ulU8DE0zhCY_I43FIQ', name: 'دانشکده-سلف علوم' },
    { id: '4F8vUDZnHNBXZLSbrqggt', name: 'دانشکده-سلف فیزیک' }
  ]);
  assert.deepEqual(second, first);

  await Api.fetchRestaurantsByGroup(tok, { force: true });
  assert.equal(fetchCount, 2);
});

test('scanAllReservations isolates single group 403/500 failure and scans remaining groups', async () => {
  Api.clearMemoryCaches();
  global.sessionStorage.clear();

  const seenBodies = [];
  global.fetch = async (url, opts) => {
    seenBodies.push({ url, body: opts.body });
    if (url.includes('GetRestaurantByPersonGroup')) {
      if (opts.body.includes('tokGroupBad')) {
        return { ok: false, status: 403, headers: { get: () => 'text/html' } };
      }
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => [{ Token: 'tokRestGood', Name: 'دانشکده-سلف علوم' }]
      };
    }
    return {
      ok: true,
      redirected: false,
      url: 'https://dining2.ut.ac.ir/Reserves/GetReservePage',
      text: async () => '<div id="MealDiv"></div>'
    };
  };

  const res = await Api.scanAllReservations({
    studentKey: 'default',
    groups: [
      { id: 'tokGroupGood_123456789', name: 'دانشکده علوم' },
      { id: 'tokGroupBad_1234567890', name: 'سلف مهمان' }
    ],
    activeGroupId: '',
    activeRestId: '',
    activeDoc: null
  });

  assert.equal(res.partialErrors, 1);
  assert.equal(
    seenBodies.some(
      (r) =>
        r.url === '/Reserves/GetReservePage' &&
        r.body === 'personGroupToken=tokGroupGood_123456789&restaurantToken=tokRestGood&isKiosk=false'
    ),
    true
  );
});

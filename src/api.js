(function (root) {
  'use strict';

  const Parser = root.UTDiningParser;
  const CACHE_PREFIX = 'ut_dining_cache_v4:';
  const REST_LIST_CACHE_KEY = 'ut_dining_rest_lists_v2';
  const REST_LIST_TTL_MS = 24 * 60 * 60 * 1000;
  const SCAN_CONCURRENCY = 3;

  const memoryRestLists = new Map();

  function encodeForm(params) {
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      usp.append(k, String(v));
    }
    return usp.toString();
  }

  async function postForm(url, params, signal) {
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: encodeForm(params),
      signal
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} on ${url}`);
    }
    return res;
  }

  function loadStoredRestLists() {
    for (const store of [
      typeof sessionStorage !== 'undefined' ? sessionStorage : null,
      typeof localStorage !== 'undefined' ? localStorage : null
    ]) {
      if (!store) continue;
      try {
        const raw = store.getItem(REST_LIST_CACHE_KEY);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // Ignore parse/storage errors
      }
    }
    return {};
  }

  function saveStoredRestLists(mapObj) {
    const serialized = JSON.stringify(mapObj);
    for (const store of [
      typeof sessionStorage !== 'undefined' ? sessionStorage : null,
      typeof localStorage !== 'undefined' ? localStorage : null
    ]) {
      if (!store) continue;
      try {
        store.setItem(REST_LIST_CACHE_KEY, serialized);
      } catch {
        // Ignore quota errors
      }
    }
  }

  async function fetchRestaurantsByGroup(groupId, { force = false, signal } = {}) {
    const key = String(groupId);
    if (!force && memoryRestLists.has(key)) {
      return memoryRestLists.get(key);
    }

    if (!force) {
      const stored = loadStoredRestLists();
      const entry = stored[key];
      if (Array.isArray(entry)) {
        memoryRestLists.set(key, entry);
        return entry;
      }
      if (
        entry &&
        Array.isArray(entry.list) &&
        typeof entry.updatedAt === 'number' &&
        Date.now() - entry.updatedAt < REST_LIST_TTL_MS
      ) {
        memoryRestLists.set(key, entry.list);
        return entry.list;
      }
    }

    const res = await postForm('/Reserves/GetRestaurantByPersonGroup', { personGroupId: key }, signal);
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await res.text();
      try {
        const parsed = JSON.parse(text);
        return normalizeRestaurantList(key, parsed);
      } catch {
        throw new Error('SESSION_EXPIRED');
      }
    }

    const data = await res.json();
    return normalizeRestaurantList(key, data);
  }

  function normalizeRestaurantList(groupKey, data) {
    if (!Array.isArray(data)) return [];
    const list = data
      .filter((item) => item && item.id != null && !item.HasError)
      .map((item) => ({
        id: String(item.id),
        name: Parser.cleanText(item.value || '')
      }))
      .filter((item) => item.id && item.name);

    memoryRestLists.set(groupKey, list);
    const stored = loadStoredRestLists();
    stored[groupKey] = { list, updatedAt: Date.now() };
    saveStoredRestLists(stored);
    return list;
  }

  async function fetchReservePage(groupId, restId, signal) {
    const res = await postForm(
      '/Reserves/GetReservePage',
      {
        personGroupId: String(groupId),
        restId: String(restId),
        isKiosk: 'false'
      },
      signal
    );

    const html = await res.text();
    if (
      res.redirected &&
      (res.url.toLowerCase().includes('login') || res.url.toLowerCase().includes('account'))
    ) {
      throw new Error('SESSION_EXPIRED');
    }
    if (!html || (!html.includes('summeryTable') && !html.includes('MealDiv'))) {
      if (html.toLowerCase().includes('login') || html.toLowerCase().includes('password')) {
        throw new Error('SESSION_EXPIRED');
      }
    }
    return html;
  }

  function getWeekCacheKey(studentKey, weekKey) {
    return `${CACHE_PREFIX}${studentKey}:${weekKey}`;
  }

  function readWeekCache(studentKey, weekKey) {
    if (!weekKey) return null;
    try {
      const raw = sessionStorage.getItem(getWeekCacheKey(studentKey, weekKey));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.restaurants) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeWeekCache(studentKey, weekKey, payload) {
    if (!weekKey) return;
    try {
      sessionStorage.setItem(getWeekCacheKey(studentKey, weekKey), JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }

  function flattenCacheRestaurants(cacheObj) {
    if (!cacheObj || !cacheObj.restaurants) return [];
    const list = [];
    for (const restEntry of Object.values(cacheObj.restaurants)) {
      if (Array.isArray(restEntry.reservations)) {
        list.push(...restEntry.reservations);
      }
    }
    return list;
  }

  async function runWithConcurrency(items, limit, workerFn, signal) {
    if (!items.length) return [];
    const workerCount = Math.max(1, Math.min(limit, items.length));
    const results = new Array(items.length);
    let cursor = 0;
    let fatalErr = null;

    async function worker() {
      while (!fatalErr) {
        if (signal && signal.aborted) {
          fatalErr = new DOMException('Aborted', 'AbortError');
          return;
        }
        const idx = cursor++;
        if (idx >= items.length) return;
        try {
          results[idx] = await workerFn(items[idx], idx);
        } catch (err) {
          fatalErr = err;
          return;
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (fatalErr) throw fatalErr;
    return results;
  }

  /**
   * Scans all enabled person groups and restaurants for the current session week.
   * Uses bounded concurrency (SCAN_CONCURRENCY) to keep mobile scanning fast and safe.
   */
  async function scanAllReservations({
    studentKey,
    groups,
    activeGroupId,
    activeRestId,
    activeDoc,
    forceRefresh = false,
    onProgress,
    onPartialUpdate,
    signal
  }) {
    let { weekKey, dates } = activeDoc ? Parser.parseWeekDates(activeDoc) : { weekKey: '', dates: [] };

    // If active restaurant is selected, parse live DOM immediately.
    let activeParsed = null;
    if (activeDoc && activeGroupId && activeRestId) {
      const activeGroupObj = groups.find((g) => g.id === activeGroupId);
      const { restSelect } = Parser.findControls(activeDoc);
      const activeRestOpt = restSelect
        ? Array.from(restSelect.options).find((o) => o.value === activeRestId)
        : null;
      activeParsed = Parser.parseReserveDocument(activeDoc, {
        groupId: activeGroupId,
        groupName: activeGroupObj ? activeGroupObj.name : '',
        restId: activeRestId,
        restName: activeRestOpt ? Parser.cleanText(activeRestOpt.textContent) : ''
      });
      if (!weekKey && activeParsed.weekKey) {
        weekKey = activeParsed.weekKey;
        dates = activeParsed.dates;
      }
    }

    // Check cache when we already know weekKey and aren't forcing a refresh.
    if (!forceRefresh && weekKey) {
      const cached = readWeekCache(studentKey, weekKey);
      if (cached && cached.complete) {
        if (activeParsed && activeGroupId && activeRestId) {
          cached.restaurants[`${activeGroupId}:${activeRestId}`] = {
            reservations: activeParsed.reservations,
            updatedAt: Date.now()
          };
          writeWeekCache(studentKey, weekKey, cached);
        }
        return {
          weekKey: cached.weekKey,
          dates: cached.dates,
          reservations: flattenCacheRestaurants(cached),
          fromCache: true
        };
      }
    }

    const cacheState = {
      weekKey,
      dates,
      complete: false,
      updatedAt: Date.now(),
      restaurants: {}
    };

    if (activeParsed && activeGroupId && activeRestId) {
      cacheState.restaurants[`${activeGroupId}:${activeRestId}`] = {
        reservations: activeParsed.reservations,
        updatedAt: Date.now()
      };
    }

    // Step 1: Resolve restaurants for all enabled groups (bounded concurrency).
    let groupsDone = 0;
    if (onProgress) {
      onProgress({
        phase: 'groups',
        done: 0,
        total: groups.length,
        label: 'دریافت لیست رستوران‌ها...'
      });
    }
    const groupRestLists = await runWithConcurrency(
      groups,
      SCAN_CONCURRENCY,
      async (group) => {
        const rests = await fetchRestaurantsByGroup(group.id, { force: forceRefresh, signal });
        groupsDone += 1;
        if (onProgress) {
          onProgress({
            phase: 'groups',
            done: groupsDone,
            total: groups.length,
            label: `دریافت گروه‌ها (${groupsDone}/${groups.length})...`
          });
        }
        return rests;
      },
      signal
    );

    const targets = [];
    groups.forEach((group, gi) => {
      for (const rest of groupRestLists[gi] || []) {
        const isCurrentActive = group.id === activeGroupId && rest.id === activeRestId;
        if (!isCurrentActive) {
          targets.push({ group, rest });
        }
      }
    });

    if (onPartialUpdate && cacheState.weekKey) {
      onPartialUpdate({
        weekKey: cacheState.weekKey,
        dates: cacheState.dates,
        reservations: flattenCacheRestaurants(cacheState)
      });
    }

    // Step 2: Fetch restaurants with bounded concurrency for current session week.
    let didFetchOther = false;
    let completed = 0;

    async function processTarget({ group, rest }) {
      try {
        const html = await fetchReservePage(group.id, rest.id, signal);
        didFetchOther = true;
        const parsed = Parser.parseReserveHtml(html, {
          groupId: group.id,
          groupName: group.name,
          restId: rest.id,
          restName: rest.name
        });

        if (!cacheState.weekKey && parsed.weekKey) {
          cacheState.weekKey = parsed.weekKey;
          cacheState.dates = parsed.dates;
        } else if (cacheState.dates.length < 7 && parsed.dates.length === 7) {
          cacheState.dates = parsed.dates;
        }

        // Only store if response belongs to the same week we are scanning.
        if (!cacheState.weekKey || !parsed.weekKey || parsed.weekKey === cacheState.weekKey) {
          cacheState.restaurants[`${group.id}:${rest.id}`] = {
            reservations: parsed.reservations,
            updatedAt: Date.now()
          };
        }

        if (onPartialUpdate && parsed.reservations.length > 0) {
          onPartialUpdate({
            weekKey: cacheState.weekKey,
            dates: cacheState.dates,
            reservations: flattenCacheRestaurants(cacheState)
          });
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (err && err.message === 'SESSION_EXPIRED') throw err;
        // Skip single restaurant failure without aborting the rest of the scan.
      } finally {
        completed += 1;
        if (onProgress) {
          onProgress({
            phase: 'restaurants',
            done: completed,
            total: targets.length,
            label: `بررسی ${completed} از ${targets.length}: ${rest.name}`
          });
        }
      }
    }

    let remainingTargets = targets;
    // When weekKey isn't known from the page yet, probe 1st target to check week cache before fan-out.
    if (!cacheState.weekKey && !forceRefresh && targets.length > 0) {
      await processTarget(targets[0]);
      remainingTargets = targets.slice(1);
      if (cacheState.weekKey) {
        const lateCached = readWeekCache(studentKey, cacheState.weekKey);
        if (lateCached && lateCached.complete) {
          if (didFetchOther && activeGroupId && activeRestId) {
            try {
              await fetchReservePage(activeGroupId, activeRestId, signal);
            } catch {
              // Ignore restore error
            }
          }
          return {
            weekKey: lateCached.weekKey,
            dates: lateCached.dates,
            reservations: flattenCacheRestaurants(lateCached),
            fromCache: true
          };
        }
      }
    }

    await runWithConcurrency(remainingTargets, SCAN_CONCURRENCY, processTarget, signal);

    // Step 3: Re-sync server session with currently viewed restaurant (without touching DOM).
    if (didFetchOther && activeGroupId && activeRestId) {
      try {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        await fetchReservePage(activeGroupId, activeRestId, signal);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    cacheState.complete = true;
    cacheState.updatedAt = Date.now();
    if (cacheState.weekKey) {
      writeWeekCache(studentKey, cacheState.weekKey, cacheState);
    }

    return {
      weekKey: cacheState.weekKey,
      dates: cacheState.dates,
      reservations: flattenCacheRestaurants(cacheState),
      fromCache: false
    };
  }

  const WEEK_ENDPOINTS = {
    prev: '/Reserves/GetPreReservePage',
    current: '/Reserves/GetCurrentReservePage',
    next: '/Reserves/GetNextReservePage'
  };

  async function switchSessionWeek(direction, groupId, restId, signal) {
    const endpoint = WEEK_ENDPOINTS[direction];
    if (!endpoint) throw new Error(`Unknown week direction: ${direction}`);
    const res = await postForm(
      endpoint,
      {
        personGroupId: String(groupId),
        restId: String(restId),
        isKiosk: 'false'
      },
      signal
    );
    const html = await res.text();
    if (!html || (!html.includes('summeryTable') && !html.includes('MealDiv'))) {
      if (html.toLowerCase().includes('login') || html.toLowerCase().includes('password')) {
        throw new Error('SESSION_EXPIRED');
      }
    }
    return html;
  }

  function updateSingleRestaurantInCache(studentKey, weekKey, groupId, restId, reservations) {
    if (!weekKey || !groupId || !restId) return null;
    const cached = readWeekCache(studentKey, weekKey);
    if (!cached) return null;
    cached.restaurants[`${groupId}:${restId}`] = {
      reservations,
      updatedAt: Date.now()
    };
    cached.updatedAt = Date.now();
    writeWeekCache(studentKey, weekKey, cached);
    return {
      weekKey: cached.weekKey,
      dates: cached.dates,
      reservations: flattenCacheRestaurants(cached)
    };
  }

  root.UTDiningApi = {
    fetchRestaurantsByGroup,
    fetchReservePage,
    switchSessionWeek,
    readWeekCache,
    writeWeekCache,
    scanAllReservations,
    updateSingleRestaurantInCache,
    runWithConcurrency
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

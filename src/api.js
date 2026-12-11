(function (root) {
  'use strict';

  const Parser = root.UTDiningParser;
  const CACHE_PREFIX = 'ut_dining_cache_v5:';
  const SCAN_CONCURRENCY = 3;

  // Per-page-load restaurant list cache (tokens rotate on full page reload, so keep in memory).
  const memoryRestLists = new Map();

  function encodeForm(params) {
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      usp.append(k, String(v));
    }
    return usp.toString();
  }

  function isLegacyNumericId(val) {
    return /^\d+$/.test(String(val || '').trim());
  }

  function buildGroupPayload(groupTokenOrId) {
    const val = String(groupTokenOrId || '');
    return isLegacyNumericId(val) ? { personGroupId: val } : { personGroupToken: val };
  }

  function buildReservePayload(groupTokenOrId, restTokenOrId) {
    const gVal = String(groupTokenOrId || '');
    const rVal = String(restTokenOrId || '');
    if (isLegacyNumericId(gVal) && isLegacyNumericId(rVal)) {
      return { personGroupId: gVal, restId: rVal, isKiosk: 'false' };
    }
    return { personGroupToken: gVal, restaurantToken: rVal, isKiosk: 'false' };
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

  function normalizeRestaurantList(groupKey, data) {
    if (!Array.isArray(data)) return [];
    const list = data
      .filter((item) => item && !item.HasError && (item.Token != null || item.token != null || item.id != null))
      .map((item) => ({
        id: String(item.Token ?? item.token ?? item.id),
        name: Parser.cleanText(item.Name ?? item.name ?? item.value ?? '')
      }))
      .filter((item) => item.id && item.name);

    memoryRestLists.set(groupKey, list);
    return list;
  }

  async function fetchRestaurantsByGroup(groupId, { force = false, signal } = {}) {
    const key = String(groupId);
    if (!force && memoryRestLists.has(key)) {
      return memoryRestLists.get(key);
    }

    const res = await postForm(
      '/Reserves/GetRestaurantByPersonGroup',
      buildGroupPayload(key),
      signal
    );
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

  async function fetchReservePage(groupId, restId, signal) {
    const res = await postForm(
      '/Reserves/GetReservePage',
      buildReservePayload(groupId, restId),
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

  function getSessionSalt(groups) {
    if (!Array.isArray(groups) || groups.length === 0) return 's0';
    return String(groups[0].id || 's0').slice(0, 16);
  }

  function getWeekCacheKey(studentKey, sessionSalt, weekKey) {
    return `${CACHE_PREFIX}${studentKey}:${sessionSalt}:${weekKey}`;
  }

  function readWeekCache(studentKey, sessionSalt, weekKey) {
    if (!weekKey) return null;
    try {
      const raw = sessionStorage.getItem(getWeekCacheKey(studentKey, sessionSalt, weekKey));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.restaurants) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeWeekCache(studentKey, sessionSalt, weekKey, payload) {
    if (!weekKey) return;
    try {
      sessionStorage.setItem(getWeekCacheKey(studentKey, sessionSalt, weekKey), JSON.stringify(payload));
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
   * Uses bounded concurrency (SCAN_CONCURRENCY) and per-session token payloads.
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
    const sessionSalt = getSessionSalt(groups);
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
      const cached = readWeekCache(studentKey, sessionSalt, weekKey);
      if (cached && cached.complete) {
        if (activeParsed && activeGroupId && activeRestId) {
          cached.restaurants[`${activeGroupId}:${activeRestId}`] = {
            reservations: activeParsed.reservations,
            updatedAt: Date.now()
          };
          writeWeekCache(studentKey, sessionSalt, weekKey, cached);
        }
        return {
          weekKey: cached.weekKey,
          dates: cached.dates,
          reservations: flattenCacheRestaurants(cached),
          fromCache: true,
          partialErrors: 0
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

    // Step 1: Resolve restaurants for all enabled groups (bounded concurrency, error-isolated).
    let groupsDone = 0;
    let failedGroups = 0;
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
        try {
          return await fetchRestaurantsByGroup(group.id, { force: forceRefresh, signal });
        } catch (err) {
          if (err && (err.name === 'AbortError' || err.message === 'SESSION_EXPIRED')) {
            throw err;
          }
          failedGroups += 1;
          return [];
        } finally {
          groupsDone += 1;
          if (onProgress) {
            onProgress({
              phase: 'groups',
              done: groupsDone,
              total: groups.length,
              label: `دریافت گروه‌ها (${groupsDone}/${groups.length})...`
            });
          }
        }
      },
      signal
    );

    if (failedGroups === groups.length && !activeParsed) {
      throw new Error('ALL_GROUPS_FAILED');
    }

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
    let failedTargets = 0;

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
        failedTargets += 1;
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
        const lateCached = readWeekCache(studentKey, sessionSalt, cacheState.weekKey);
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
            fromCache: true,
            partialErrors: 0
          };
        }
      }
    }

    await runWithConcurrency(remainingTargets, SCAN_CONCURRENCY, processTarget, signal);

    if (targets.length > 0 && failedTargets === targets.length && !activeParsed) {
      throw new Error('ALL_TARGETS_FAILED');
    }

    // Step 3: Re-sync server session with currently viewed restaurant (without touching DOM).
    if (didFetchOther && activeGroupId && activeRestId) {
      try {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        await fetchReservePage(activeGroupId, activeRestId, signal);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
    }

    const totalErrors = failedGroups + failedTargets;
    cacheState.complete = totalErrors === 0;
    cacheState.updatedAt = Date.now();
    if (cacheState.weekKey && cacheState.complete) {
      writeWeekCache(studentKey, sessionSalt, cacheState.weekKey, cacheState);
    }

    return {
      weekKey: cacheState.weekKey,
      dates: cacheState.dates,
      reservations: flattenCacheRestaurants(cacheState),
      fromCache: false,
      partialErrors: totalErrors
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
    const res = await postForm(endpoint, buildReservePayload(groupId, restId), signal);
    const html = await res.text();
    if (!html || (!html.includes('summeryTable') && !html.includes('MealDiv'))) {
      if (html.toLowerCase().includes('login') || html.toLowerCase().includes('password')) {
        throw new Error('SESSION_EXPIRED');
      }
    }
    return html;
  }

  function updateSingleRestaurantInCache(studentKey, groups, weekKey, groupId, restId, reservations) {
    if (!weekKey || !groupId || !restId) return null;
    const sessionSalt = getSessionSalt(groups);
    const cached = readWeekCache(studentKey, sessionSalt, weekKey);
    if (!cached) return null;
    cached.restaurants[`${groupId}:${restId}`] = {
      reservations,
      updatedAt: Date.now()
    };
    cached.updatedAt = Date.now();
    writeWeekCache(studentKey, sessionSalt, weekKey, cached);
    return {
      weekKey: cached.weekKey,
      dates: cached.dates,
      reservations: flattenCacheRestaurants(cached)
    };
  }

  function clearMemoryCaches() {
    memoryRestLists.clear();
  }

  root.UTDiningApi = {
    buildGroupPayload,
    buildReservePayload,
    fetchRestaurantsByGroup,
    fetchReservePage,
    switchSessionWeek,
    getSessionSalt,
    readWeekCache,
    writeWeekCache,
    scanAllReservations,
    updateSingleRestaurantInCache,
    runWithConcurrency,
    clearMemoryCaches
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

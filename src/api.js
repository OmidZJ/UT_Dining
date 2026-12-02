(function (root) {
  'use strict';

  const Parser = root.UTDiningParser;
  const CACHE_PREFIX = 'ut_dining_cache_v4:';
  const REST_LIST_CACHE_KEY = 'ut_dining_rest_lists_v1';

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
    try {
      const raw = sessionStorage.getItem(REST_LIST_CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveStoredRestLists(mapObj) {
    try {
      sessionStorage.setItem(REST_LIST_CACHE_KEY, JSON.stringify(mapObj));
    } catch {
      // Ignore quota errors
    }
  }

  async function fetchRestaurantsByGroup(groupId, { force = false, signal } = {}) {
    const key = String(groupId);
    if (!force && memoryRestLists.has(key)) {
      return memoryRestLists.get(key);
    }

    if (!force) {
      const stored = loadStoredRestLists();
      if (Array.isArray(stored[key])) {
        memoryRestLists.set(key, stored[key]);
        return stored[key];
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
    stored[groupKey] = list;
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

  /**
   * Scans all enabled person groups and restaurants for the current session week.
   * Uses sequential fetching to stay safe with ASP.NET MVC session locking.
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

    // Step 1: Resolve restaurants for all enabled groups.
    const targets = [];
    for (let gi = 0; gi < groups.length; gi++) {
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const group = groups[gi];
      if (onProgress) {
        onProgress({
          phase: 'groups',
          done: gi,
          total: groups.length,
          label: `دریافت لیست رستوران‌های «${group.name}»...`
        });
      }
      const rests = await fetchRestaurantsByGroup(group.id, { force: forceRefresh, signal });
      for (const rest of rests) {
        const isCurrentActive = group.id === activeGroupId && rest.id === activeRestId;
        if (!isCurrentActive) {
          targets.push({ group, rest });
        }
      }
    }

    if (onPartialUpdate && cacheState.weekKey) {
      onPartialUpdate({
        weekKey: cacheState.weekKey,
        dates: cacheState.dates,
        reservations: flattenCacheRestaurants(cacheState)
      });
    }

    // Step 2: Fetch each restaurant sequentially for current session week.
    let didFetchOther = false;
    for (let i = 0; i < targets.length; i++) {
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const { group, rest } = targets[i];
      if (onProgress) {
        onProgress({
          phase: 'restaurants',
          done: i,
          total: targets.length,
          label: `بررسی ${i + 1} از ${targets.length}: ${rest.name}`
        });
      }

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
          if (!forceRefresh) {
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
      }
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
    updateSingleRestaurantInCache
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

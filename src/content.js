(function () {
  'use strict';

  const Parser = window.UTDiningParser;
  const Api = window.UTDiningApi;

  const STORAGE_KEYS = {
    DISABLED_GROUP_NAMES: 'utd_disabled_group_names',
    UNIFIED_GRID_MODE: 'utd_unified_grid_mode',
    PANEL_COLLAPSED: 'utd_panel_collapsed',
    LAST_SNAPSHOT: 'utd_last_snapshot'
  };

  const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

  const state = {
    studentKey: 'default',
    groups: [],
    disabledGroupNames: new Set(),
    unifiedGridMode: true,
    panelCollapsed: false,
    filterOpen: false,
    weekKey: '',
    completedWeekKey: '',
    weekOffset: 0,
    dates: [],
    reservations: [],
    scanning: false,
    progressText: '',
    errorText: '',
    abortController: null,
    activeGroupId: '',
    activeRestId: '',
    isJumping: false,
    lastDomSignature: ''
  };

  function toPersianDigits(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const LOCAL_SETTINGS_PREFIX = 'ut_dining_setting_v1:';

  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && Boolean(chrome.storage && chrome.storage.local);
  }

  async function loadSettings() {
    let data = {};
    if (hasChromeStorage()) {
      data = await chrome.storage.local.get([
        STORAGE_KEYS.DISABLED_GROUP_NAMES,
        STORAGE_KEYS.UNIFIED_GRID_MODE,
        STORAGE_KEYS.PANEL_COLLAPSED
      ]);
    } else {
      try {
        for (const key of [
          STORAGE_KEYS.DISABLED_GROUP_NAMES,
          STORAGE_KEYS.UNIFIED_GRID_MODE,
          STORAGE_KEYS.PANEL_COLLAPSED
        ]) {
          const raw = localStorage.getItem(LOCAL_SETTINGS_PREFIX + key);
          if (raw !== null) data[key] = JSON.parse(raw);
        }
      } catch {
        // Ignore storage errors
      }
    }

    if (Array.isArray(data[STORAGE_KEYS.DISABLED_GROUP_NAMES])) {
      state.disabledGroupNames = new Set(data[STORAGE_KEYS.DISABLED_GROUP_NAMES].map(String));
    }
    if (typeof data[STORAGE_KEYS.UNIFIED_GRID_MODE] === 'boolean') {
      state.unifiedGridMode = data[STORAGE_KEYS.UNIFIED_GRID_MODE];
    }
    if (typeof data[STORAGE_KEYS.PANEL_COLLAPSED] === 'boolean') {
      state.panelCollapsed = data[STORAGE_KEYS.PANEL_COLLAPSED];
    }
  }

  function saveSetting(key, value) {
    if (hasChromeStorage()) {
      chrome.storage.local.set({ [key]: value }).catch(() => {});
    } else {
      try {
        localStorage.setItem(LOCAL_SETTINGS_PREFIX + key, JSON.stringify(value));
      } catch {
        // Ignore storage errors
      }
    }
  }

  function saveSnapshotForPopup() {
    if (!hasChromeStorage()) return;
    const snapshot = {
      updatedAt: Date.now(),
      weekKey: state.weekKey,
      dates: state.dates,
      reservations: state.reservations,
      groups: state.groups,
      disabledGroupNames: Array.from(state.disabledGroupNames),
      activeGroupId: state.activeGroupId,
      activeRestId: state.activeRestId,
      scanning: state.scanning,
      progressText: state.progressText
    };
    chrome.storage.local.set({ [STORAGE_KEYS.LAST_SNAPSHOT]: snapshot }).catch(() => {});
  }

  function getEnabledGroups() {
    const enabled = state.groups.filter((g) => !state.disabledGroupNames.has(g.name));
    return enabled.length > 0 ? enabled : state.groups;
  }

  function groupSlotsByMealAndDay(reservations) {
    const map = new Map();
    for (const r of reservations) {
      const key = `${r.mealKey}:${r.dayIndex}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    return map;
  }

  function formatCellTooltip(items, nowInfo) {
    return items
      .map((r) => {
        const isCurrent = r.groupId === state.activeGroupId && r.restId === state.activeRestId;
        const foodStr = r.foods && r.foods.length > 0
          ? r.foods.map((f) => f.name).join('، ')
          : r.statusText;
        const disp = Parser.getDisplayStatus(r, nowInfo);
        const prefix = isCurrent ? '★ [سلف فعلی] ' : '• ';
        return `${prefix}${r.restName}\n   ${foodStr} (${disp.label})`;
      })
      .join('\n');
  }

  function pickPriorityDisplayType(items, nowInfo) {
    const types = items.map((r) => Parser.getDisplayStatus(r, nowInfo).type);
    if (types.includes('pending')) return 'pending';
    if (types.includes('sent')) return 'sent';
    if (types.includes('received')) return 'received';
    if (types.includes('missed')) return 'missed';
    return 'other';
  }

  /**
   * Enhances the native <table class="summeryTable reserveFoodMeal"> in-place.
   */
  function updateNativeSummaryGrid() {
    const table = document.querySelector('table.summeryTable.reserveFoodMeal, table.summeryTable');
    if (!table) return;

    const nowInfo = Parser.getTehranNowInfo();
    const slotMap = groupSlotsByMealAndDay(state.reservations);
    const rows = Array.from(table.querySelectorAll('tr'));

    for (const row of rows) {
      const mealCell = row.querySelector('td.TimeMeal');
      const meal = Parser.detectMeal(mealCell ? mealCell.textContent : '');
      if (!meal) continue;

      const dayCells = Array.from(row.querySelectorAll('td.summeryTd'));
      dayCells.forEach((cell, dayIndex) => {
        if (dayIndex > 6) return;

        // Preserve native state once so toggle back to "Current Self Only" is lossless.
        if (!cell.hasAttribute('data-utd-init')) {
          cell.setAttribute('data-utd-init', '1');
          cell.setAttribute('data-utd-native-class', cell.className);
          const nativeTip = cell.querySelector('.mytooltiptext');
          cell.setAttribute('data-utd-native-tip', nativeTip ? nativeTip.textContent : '');
        }

        const nativeClass = cell.getAttribute('data-utd-native-class') || 'summeryTd mytooltip';
        const nativeTipText = cell.getAttribute('data-utd-native-tip') || '';
        const tipEl = cell.querySelector('.mytooltiptext');

        cell.className = nativeClass;
        cell.removeAttribute('data-utd-jump-group');
        cell.removeAttribute('data-utd-jump-rest');
        if (tipEl) {
          tipEl.classList.remove('utd-tooltip-rich');
          tipEl.textContent = nativeTipText;
        }

        if (!state.unifiedGridMode) return;

        const slotItems = slotMap.get(`${meal.key}:${dayIndex}`) || [];
        if (slotItems.length === 0) return;

        const currentItems = slotItems.filter(
          (r) => r.groupId === state.activeGroupId && r.restId === state.activeRestId
        );
        const otherItems = slotItems.filter(
          (r) => !(r.groupId === state.activeGroupId && r.restId === state.activeRestId)
        );
        const hasCurrent = currentItems.length > 0;

        if (hasCurrent) {
          const curType = pickPriorityDisplayType(currentItems, nowInfo);
          if (curType !== 'other') {
            cell.classList.add(`utd-cur-${curType}`);
          }
        } else if (otherItems.length > 0) {
          const otherType = pickPriorityDisplayType(otherItems, nowInfo);
          cell.classList.add(`utd-other-${otherType === 'other' ? 'warning' : otherType}`);
          if (otherItems.length === 1) {
            cell.setAttribute('data-utd-jump-group', otherItems[0].groupId);
            cell.setAttribute('data-utd-jump-rest', otherItems[0].restId);
            cell.setAttribute('data-utd-jump-group-name', otherItems[0].groupName || '');
            cell.setAttribute('data-utd-jump-rest-name', otherItems[0].restName || '');
          }
        }

        if (slotItems.length > 1 || (hasCurrent && otherItems.length > 0)) {
          cell.classList.add('utd-has-multi');
        }

        if (tipEl) {
          tipEl.classList.add('utd-tooltip-rich');
          tipEl.textContent = formatCellTooltip(slotItems, nowInfo);
        }
      });
    }

    // Bind one-time click listener for jumping to another self directly from mini grid.
    if (!table.hasAttribute('data-utd-click-bound')) {
      table.setAttribute('data-utd-click-bound', '1');
      table.addEventListener('click', (e) => {
        const td = e.target.closest('td.summeryTd');
        if (!td) return;
        const gId = td.getAttribute('data-utd-jump-group');
        const rId = td.getAttribute('data-utd-jump-rest');
        const gName = td.getAttribute('data-utd-jump-group-name') || '';
        const rName = td.getAttribute('data-utd-jump-rest-name') || '';
        if (gId && rId) {
          jumpToRestaurant(gId, rId, gName, rName);
        }
      });
    }

    renderMiniGridToggle(table);
  }

  function renderMiniGridToggle(table) {
    const wrapper = table.parentElement;
    if (!wrapper) return;

    let controls = wrapper.querySelector('.utd-grid-controls');
    if (!controls) {
      controls = document.createElement('div');
      controls.className = 'utd-grid-controls';
      wrapper.appendChild(controls);

      controls.addEventListener('click', (e) => {
        const btn = e.target.closest('.utd-toggle-btn');
        if (!btn) return;
        const mode = btn.getAttribute('data-mode') === 'unified';
        if (state.unifiedGridMode !== mode) {
          state.unifiedGridMode = mode;
          saveSetting(STORAGE_KEYS.UNIFIED_GRID_MODE, mode);
          updateNativeSummaryGrid();
        }
      });
    }

    controls.innerHTML = `
      <div class="utd-toggle-group">
        <button type="button" class="utd-toggle-btn ${state.unifiedGridMode ? 'utd-active' : ''}" data-mode="unified">همه سلف‌ها</button>
        <button type="button" class="utd-toggle-btn ${!state.unifiedGridMode ? 'utd-active' : ''}" data-mode="current">فقط سلف فعلی</button>
      </div>
      <div class="utd-legend">
        <span class="utd-legend-item"><i class="utd-swatch utd-swatch-current"></i>پُر: فعلی</span>
        <span class="utd-legend-item"><i class="utd-swatch utd-swatch-other"></i>کادردار: سایر</span>
        <span class="utd-legend-item"><i class="utd-swatch utd-swatch-multi"></i>هر دو</span>
      </div>
    `;
  }

  function findCommonAncestor(a, b) {
    if (!a || !b) return null;
    const ancestorsA = new Set();
    let cur = a;
    while (cur) {
      ancestorsA.add(cur);
      cur = cur.parentElement;
    }
    cur = b;
    while (cur) {
      if (ancestorsA.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function findPanelMountTarget() {
    const tabsEl = document.querySelector('.tabs');
    if (tabsEl && tabsEl.parentElement) {
      return { target: tabsEl, position: 'beforebegin' };
    }

    const { groupSelect, restSelect } = Parser.findControls(document);
    if (groupSelect && restSelect) {
      const wrapper = findCommonAncestor(groupSelect, restSelect);
      if (wrapper) {
        // Insert right after the <br> or the second dropdown column at full wrapper width.
        const br = Array.from(wrapper.children).find((c) => c.tagName === 'BR');
        if (br) {
          return { target: br, position: 'afterend' };
        }
        const directChildren = Array.from(wrapper.children);
        const restTopChild = directChildren.find((c) => c.contains(restSelect));
        if (restTopChild) {
          return { target: restTopChild, position: 'afterend' };
        }
        return { target: wrapper, position: 'beforeend' };
      }
    }

    const panelBody = document.querySelector('.panel-body, .container, .body-content, main') || document.body;
    return { target: panelBody, position: 'beforeend' };
  }

  function findNativeWeekButton(direction) {
    const labels = {
      prev: 'هفته قبل',
      current: 'این هفته',
      next: 'هفته بعد'
    };
    const keyword = labels[direction];
    if (!keyword) return null;
    const links = Array.from(document.querySelectorAll('.tabs a, a, button'));
    return links.find(
      (el) => !el.closest('#utd-summary-panel') && Parser.cleanText(el.textContent) === keyword
    ) || null;
  }

  async function handleWeekSwitch(direction) {
    if (state.scanning) return;

    if (direction === 'current') state.weekOffset = 0;
    else if (direction === 'next') state.weekOffset += 1;
    else if (direction === 'prev') state.weekOffset -= 1;

    const nativeBtn = findNativeWeekButton(direction);
    if (nativeBtn) {
      nativeBtn.click();
      return;
    }

    // When no restaurant is selected yet, advance server session week directly and scan.
    readActiveContext();
    const groups = getEnabledGroups();
    if (groups.length === 0) return;

    const targetGroupId = state.activeGroupId || groups[0].id;
    state.scanning = true;
    state.errorText = '';
    state.progressText = 'در حال تغییر هفته...';
    renderSummaryPanel();

    try {
      const rests = await Api.fetchRestaurantsByGroup(targetGroupId);
      const targetRestId =
        state.activeRestId || (rests[0] ? rests[0].id : '');
      if (!targetRestId) {
        state.scanning = false;
        state.progressText = '';
        renderSummaryPanel();
        return;
      }

      const html = await Api.switchSessionWeek(direction, targetGroupId, targetRestId);
      const parsed = Parser.parseReserveHtml(html, {
        groupId: targetGroupId,
        groupName: (groups.find((g) => g.id === targetGroupId) || {}).name || '',
        restId: targetRestId,
        restName: (rests.find((r) => r.id === targetRestId) || {}).name || ''
      });

      if (parsed.weekKey) {
        state.weekKey = parsed.weekKey;
        state.dates = parsed.dates;
      }

      await runScan({ forceRefresh: false, explicitWeekKey: parsed.weekKey, explicitDates: parsed.dates });
    } catch (err) {
      state.scanning = false;
      state.progressText = '';
      state.errorText =
        err && err.message === 'SESSION_EXPIRED'
          ? 'نشست کاربری شما منقضی شده است؛ لطفاً صفحه را رفرش کنید و دوباره وارد شوید.'
          : 'خطا در تغییر هفته. لطفاً صفحه را رفرش کنید.';
      renderSummaryPanel();
    }
  }

  function ensureSummaryPanel() {
    let panel = document.getElementById('utd-summary-panel');
    if (panel) {
      // If somehow mounted inside a narrow column, relocate to full-width target.
      const parentWidth = panel.parentElement ? panel.parentElement.getBoundingClientRect().width : 0;
      const inFormGroup = Boolean(panel.parentElement && panel.parentElement.closest('.form-group'));
      if (inFormGroup || (window.innerWidth > 900 && parentWidth > 0 && parentWidth < 700)) {
        const { target, position } = findPanelMountTarget();
        target.insertAdjacentElement(position, panel);
      }
      return panel;
    }

    panel = document.createElement('section');
    panel.id = 'utd-summary-panel';
    const { target, position } = findPanelMountTarget();
    target.insertAdjacentElement(position, panel);

    panel.addEventListener('click', (e) => {
      const weekBtn = e.target.closest('[data-utd-week]');
      if (weekBtn) {
        handleWeekSwitch(weekBtn.getAttribute('data-utd-week'));
        return;
      }

      const actionBtn = e.target.closest('[data-utd-action]');
      if (actionBtn) {
        const action = actionBtn.getAttribute('data-utd-action');
        if (action === 'refresh') {
          runScan({ forceRefresh: true });
        } else if (action === 'toggle-filter') {
          state.filterOpen = !state.filterOpen;
          renderSummaryPanel();
        } else if (action === 'toggle-collapse') {
          state.panelCollapsed = !state.panelCollapsed;
          saveSetting(STORAGE_KEYS.PANEL_COLLAPSED, state.panelCollapsed);
          renderSummaryPanel();
        }
        return;
      }

      const card = e.target.closest('.utd-res-card, .utd-inline-dot[data-utd-jump-group]');
      if (card) {
        const gId = card.getAttribute('data-utd-jump-group');
        const rId = card.getAttribute('data-utd-jump-rest');
        const gName = card.getAttribute('data-utd-jump-group-name') || '';
        const rName = card.getAttribute('data-utd-jump-rest-name') || '';
        if (gId && rId) {
          jumpToRestaurant(gId, rId, gName, rName);
        }
      }
    });

    panel.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-utd-group-name]');
      if (!cb) return;
      const gName = cb.getAttribute('data-utd-group-name');
      if (cb.checked) {
        state.disabledGroupNames.delete(gName);
      } else {
        state.disabledGroupNames.add(gName);
      }
      saveSetting(STORAGE_KEYS.DISABLED_GROUP_NAMES, Array.from(state.disabledGroupNames));
      runScan({ forceRefresh: cb.checked });
    });

    return panel;
  }

  function renderInlineMiniMatrixHtml(reservations, nowInfo) {
    const slotMap = groupSlotsByMealAndDay(reservations);
    const shortDays = ['ش', '۱', '۲', '۳', '۴', '۵', 'ج'];
    const orderedMeals = [
      { key: 'lunch', label: 'ناهار' },
      { key: 'dinner', label: 'شام' },
      { key: 'breakfast', label: 'صبحانه' }
    ];

    const headerCells = shortDays.map((d) => `<th>${d}</th>`).join('');
    const bodyRows = orderedMeals
      .map((m) => {
        const cells = shortDays
          .map((_, dayIdx) => {
            const items = slotMap.get(`${m.key}:${dayIdx}`) || [];
            if (items.length === 0) {
              return `<td><span class="utd-inline-dot" title="خالی"></span></td>`;
            }
            const dotType = pickPriorityDisplayType(items, nowInfo);
            const cls = `utd-dot-${dotType === 'other' ? 'sent' : dotType}`;
            const jumpAttrs =
              items.length === 1
                ? `data-utd-jump-group="${escapeHtml(items[0].groupId)}" data-utd-jump-rest="${escapeHtml(items[0].restId)}" data-utd-jump-group-name="${escapeHtml(items[0].groupName || '')}" data-utd-jump-rest-name="${escapeHtml(items[0].restName || '')}" style="cursor:pointer;"`
                : '';
            const title = formatCellTooltip(items, nowInfo);
            return `<td><span class="utd-inline-dot ${cls}" ${jumpAttrs} title="${escapeHtml(title)}"></span></td>`;
          })
          .join('');
        return `<tr><th>${m.label}</th>${cells}</tr>`;
      })
      .join('');

    const hasUpcomingSent = reservations.some(
      (r) => Parser.getDisplayStatus(r, nowInfo).type === 'sent'
    );

    return `
      <div class="utd-inline-matrix-wrap">
        <span class="utd-inline-matrix-caption">جدول خلاصه یکپارچه هفته:</span>
        <table class="utd-inline-matrix">
          <thead><tr><th></th>${headerCells}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
        <div class="utd-inline-legend">
          <span class="utd-inline-legend-item"><span class="utd-inline-dot utd-dot-received"></span>دریافت شده</span>
          <span class="utd-inline-legend-item"><span class="utd-inline-dot utd-dot-missed"></span>دریافت نشده</span>
          ${
            hasUpcomingSent
              ? '<span class="utd-inline-legend-item"><span class="utd-inline-dot utd-dot-sent"></span>در انتظار تحویل</span>'
              : ''
          }
          <span class="utd-inline-legend-item"><span class="utd-inline-dot utd-dot-pending"></span>رزرو باز</span>
        </div>
      </div>
    `;
  }

  function renderSummaryPanel() {
    const panel = ensureSummaryPanel();
    const nowInfo = Parser.getTehranNowInfo();
    const visibleReservations = state.reservations.filter(
      (r) => !state.disabledGroupNames.has(r.groupName)
    );

    const mealOrder = { breakfast: 0, lunch: 1, dinner: 2 };
    const byDay = Array.from({ length: 7 }, () => []);
    for (const r of visibleReservations) {
      if (r.dayIndex >= 0 && r.dayIndex <= 6) {
        byDay[r.dayIndex].push(r);
      }
    }
    for (const dayList of byDay) {
      dayList.sort((a, b) => (mealOrder[a.mealKey] ?? 9) - (mealOrder[b.mealKey] ?? 9));
    }

    const totalCount = visibleReservations.length;
    const weekLabel =
      state.dates.length >= 7
        ? `${toPersianDigits(state.dates[0])} تا ${toPersianDigits(state.dates[6])}`
        : state.weekKey
        ? toPersianDigits(state.weekKey)
        : 'هفته جاری';

    const hasNativeGrid = Boolean(
      document.querySelector('table.summeryTable.reserveFoodMeal, table.summeryTable')
    );

    const filterHtml = state.groups
      .map((g) => {
        const checked = !state.disabledGroupNames.has(g.name) ? 'checked' : '';
        return `
          <label class="utd-filter-label">
            <input type="checkbox" data-utd-group-name="${escapeHtml(g.name)}" ${checked} />
            <span>${escapeHtml(toPersianDigits(g.name))}</span>
          </label>
        `;
      })
      .join('');

    const daysHtml = Parser.DAY_NAMES.map((dayName, idx) => {
      const dayItems = byDay[idx];
      const dateStr = state.dates[idx] ? toPersianDigits(state.dates[idx]) : '';
      const hasItemsCls = dayItems.length > 0 ? 'utd-day-has-items' : '';

      const cardsHtml =
        dayItems.length === 0
          ? `<div class="utd-empty-day">— بدون رزرو —</div>`
          : dayItems
              .map((r) => {
                const isCurrent =
                  r.groupId === state.activeGroupId && r.restId === state.activeRestId;
                const foodText =
                  r.foods && r.foods.length > 0
                    ? r.foods.map((f) => f.name).join(' + ')
                    : '';
                const disp = Parser.getDisplayStatus(r, nowInfo);
                const statusCls = `utd-status-${disp.type}`;
                const mealCls = `utd-meal-${r.mealKey}`;
                return `
                  <button type="button"
                    class="utd-res-card ${mealCls} ${isCurrent ? 'utd-is-current' : ''}"
                    data-utd-jump-group="${escapeHtml(r.groupId)}"
                    data-utd-jump-rest="${escapeHtml(r.restId)}"
                    data-utd-jump-group-name="${escapeHtml(r.groupName || '')}"
                    data-utd-jump-rest-name="${escapeHtml(r.restName || '')}"
                    title="کلیک برای رفتن به ${escapeHtml(r.groupName)} ← ${escapeHtml(r.restName)}">
                    <div class="utd-res-top">
                      <span class="utd-meal-pill">${escapeHtml(r.mealLabel)}</span>
                      <span class="utd-status-pill ${statusCls}">${escapeHtml(disp.label)}</span>
                    </div>
                    <div class="utd-rest-name">${escapeHtml(toPersianDigits(r.restName))}</div>
                    ${foodText ? `<div class="utd-food-name">${escapeHtml(toPersianDigits(foodText))}</div>` : ''}
                    ${isCurrent ? `<div class="utd-current-tag">● سلف فعلی</div>` : ''}
                  </button>
                `;
              })
              .join('');

      return `
        <div class="utd-day-col ${hasItemsCls}">
          <div class="utd-day-header">
            <span class="utd-day-name">${escapeHtml(dayName)}</span>
            <span class="utd-day-date">${escapeHtml(dateStr)}</span>
          </div>
          <div class="utd-day-items">${cardsHtml}</div>
        </div>
      `;
    }).join('');

    panel.innerHTML = `
      <div class="utd-panel-header">
        <div class="utd-header-right">
          <span class="utd-title">🍽️ نمای یکپارچه رزروهای هفته</span>
          <span class="utd-week-badge">${escapeHtml(weekLabel)}</span>
          <span class="utd-count-badge">${toPersianDigits(totalCount)} وعده رزروشده</span>
        </div>
        <div class="utd-header-left">
          <div class="utd-week-nav">
            <button type="button" class="utd-week-btn ${state.weekOffset < 0 ? 'utd-week-active' : ''}" data-utd-week="prev" ${state.scanning ? 'disabled' : ''}>◀ هفته قبل</button>
            <button type="button" class="utd-week-btn ${state.weekOffset === 0 ? 'utd-week-active' : ''}" data-utd-week="current" ${state.scanning ? 'disabled' : ''}>هفته جاری</button>
            <button type="button" class="utd-week-btn ${state.weekOffset > 0 ? 'utd-week-active' : ''}" data-utd-week="next" ${state.scanning ? 'disabled' : ''}>هفته بعد ▶</button>
          </div>
          ${
            state.scanning
              ? `<span class="utd-status-text"><span class="utd-spinner"></span>${escapeHtml(
                  state.progressText || 'در حال بررسی سلف‌ها...'
                )}</span>`
              : state.progressText
              ? `<span class="utd-status-text">${escapeHtml(state.progressText)}</span>`
              : ''
          }
          <button type="button" class="utd-btn" data-utd-action="toggle-filter">⚙️ گروه‌ها</button>
          <button type="button" class="utd-btn" data-utd-action="refresh" ${
            state.scanning ? 'disabled' : ''
          }>🔄 به‌روزرسانی</button>
          <button type="button" class="utd-btn" data-utd-action="toggle-collapse">${
            state.panelCollapsed ? 'باز کردن ▾' : 'جمع کردن ▴'
          }</button>
        </div>
      </div>
      <div class="utd-filter-bar" ${state.filterOpen ? '' : 'hidden'}>
        <span class="utd-filter-title">گروه‌های فعال در اسکن:</span>
        ${filterHtml}
      </div>
      <div class="utd-panel-body" ${state.panelCollapsed ? 'hidden' : ''}>
        ${state.errorText ? `<div class="utd-alert">${escapeHtml(state.errorText)}</div>` : ''}
        ${!hasNativeGrid ? renderInlineMiniMatrixHtml(visibleReservations, nowInfo) : ''}
        <div class="utd-days-grid">${daysHtml}</div>
      </div>
    `;
  }

  function findOptionByValueOrName(selectEl, targetValue, targetName) {
    const opts = Array.from(selectEl.options || []);
    const byVal = opts.find((o) => String(o.value) === String(targetValue));
    if (byVal) return byVal;
    if (targetName) {
      const cleanTarget = Parser.cleanText(targetName);
      return opts.find((o) => Parser.cleanText(o.textContent) === cleanTarget) || null;
    }
    return null;
  }

  function waitForOption(selectEl, targetValue, targetName = '', timeoutMs = 6000) {
    return new Promise((resolve) => {
      const getOpt = () => findOptionByValueOrName(selectEl, targetValue, targetName);
      const existing = getOpt();
      if (existing) {
        resolve(existing);
        return;
      }

      const observer = new MutationObserver(() => {
        const opt = getOpt();
        if (opt) {
          clearTimeout(timer);
          observer.disconnect();
          resolve(opt);
        }
      });

      observer.observe(selectEl, { childList: true, subtree: true });
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(getOpt());
      }, timeoutMs);
    });
  }

  async function jumpToRestaurant(targetGroupId, targetRestId, targetGroupName = '', targetRestName = '') {
    if (state.isJumping) return;
    const { groupSelect, restSelect } = Parser.findControls(document);
    if (!groupSelect || !restSelect) return;

    state.isJumping = true;
    try {
      const groupOpt = findOptionByValueOrName(groupSelect, targetGroupId, targetGroupName);
      if (!groupOpt) return;

      if (String(groupSelect.value) !== String(groupOpt.value)) {
        groupSelect.value = String(groupOpt.value);
        groupSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const readyOpt = await waitForOption(restSelect, targetRestId, targetRestName, 6000);
        if (!readyOpt) return;
      }

      const restOpt = findOptionByValueOrName(restSelect, targetRestId, targetRestName);
      if (restOpt && String(restSelect.value) !== String(restOpt.value)) {
        restSelect.value = String(restOpt.value);
        restSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } finally {
      state.isJumping = false;
    }
  }

  function readActiveContext() {
    const { groupSelect, restSelect } = Parser.findControls(document);
    state.studentKey = Parser.extractStudentKey(document);
    state.groups = Parser.getSelectOptions(groupSelect);

    const gVal = groupSelect ? Parser.cleanText(groupSelect.value) : '';
    const rVal = restSelect ? Parser.cleanText(restSelect.value) : '';
    const validRest =
      rVal && rVal !== '-1' && rVal !== '0' && restSelect?.selectedOptions?.[0]?.textContent?.trim() !== 'انتخاب';

    state.activeGroupId = gVal;
    state.activeRestId = validRest ? rVal : '';
  }

  function syncActiveRestaurantFromDom() {
    if (!state.activeGroupId || !state.activeRestId) return false;
    const activeGroupObj = state.groups.find((g) => g.id === state.activeGroupId);
    const { restSelect } = Parser.findControls(document);
    const activeRestOpt = restSelect
      ? Array.from(restSelect.options).find((o) => o.value === state.activeRestId)
      : null;

    const parsed = Parser.parseReserveDocument(document, {
      groupId: state.activeGroupId,
      groupName: activeGroupObj ? activeGroupObj.name : '',
      restId: state.activeRestId,
      restName: activeRestOpt ? Parser.cleanText(activeRestOpt.textContent) : ''
    });

    if (!parsed.weekKey) return false;
    state.weekKey = parsed.weekKey;
    state.dates = parsed.dates;

    const updated = Api.updateSingleRestaurantInCache(
      state.studentKey,
      state.groups,
      parsed.weekKey,
      state.activeGroupId,
      state.activeRestId,
      parsed.reservations
    );

    if (updated) {
      state.reservations = updated.reservations;
      saveSnapshotForPopup();
      return true;
    }
    return false;
  }

  async function runScan({ forceRefresh = false, explicitWeekKey = '', explicitDates = null } = {}) {
    readActiveContext();
    if (state.groups.length === 0) return;

    if (state.abortController) {
      state.abortController.abort();
    }
    const controller = new AbortController();
    state.abortController = controller;

    if (explicitWeekKey) state.weekKey = explicitWeekKey;
    if (explicitDates && explicitDates.length) state.dates = explicitDates;

    state.scanning = true;
    state.errorText = '';
    state.progressText = 'شروع بررسی سلف‌ها...';
    renderSummaryPanel();
    updateNativeSummaryGrid();
    saveSnapshotForPopup();

    if (forceRefresh && Api.clearMemoryCaches) {
      Api.clearMemoryCaches();
    }

    try {
      const result = await Api.scanAllReservations({
        studentKey: state.studentKey,
        groups: getEnabledGroups(),
        activeGroupId: state.activeGroupId,
        activeRestId: state.activeRestId,
        activeDoc: state.activeRestId ? document : null,
        forceRefresh,
        signal: controller.signal,
        onProgress: ({ label }) => {
          state.progressText = label;
          renderSummaryPanel();
        },
        onPartialUpdate: (partial) => {
          if (partial.weekKey) state.weekKey = partial.weekKey;
          if (partial.dates && partial.dates.length) state.dates = partial.dates;
          state.reservations = partial.reservations;
          renderSummaryPanel();
          updateNativeSummaryGrid();
          saveSnapshotForPopup();
        }
      });

      if (controller.signal.aborted) return;

      state.weekKey = result.weekKey || state.weekKey;
      state.completedWeekKey = result.partialErrors ? '' : state.weekKey;
      state.dates = result.dates && result.dates.length ? result.dates : state.dates;
      state.reservations = result.reservations;
      state.scanning = false;
      state.errorText =
        result.partialErrors > 0
          ? `اطلاعات ${toPersianDigits(result.partialErrors)} مورد دریافت نشد؛ بقیه رزروها نمایش داده شدند.`
          : '';
      state.progressText = result.fromCache ? 'بارگذاری از حافظه موقت' : 'به‌روزرسانی کامل شد';
      renderSummaryPanel();
      updateNativeSummaryGrid();
      saveSnapshotForPopup();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      state.scanning = false;
      state.progressText = '';
      state.errorText =
        err && err.message === 'SESSION_EXPIRED'
          ? 'نشست کاربری شما منقضی شده است؛ لطفاً صفحه را رفرش کنید و دوباره وارد شوید.'
          : 'خطا در دریافت اطلاعات سلف‌ها. صفحه را رفرش کنید یا دکمه به‌روزرسانی را بزنید.';
      renderSummaryPanel();
      saveSnapshotForPopup();
    }
  }

  function computeDomSignature() {
    readActiveContext();
    const { weekKey } = Parser.parseWeekDates(document);
    const summaryItems = Parser.parseSummaryTable(document);
    const checkedCount = document.querySelectorAll(
      '.WeekMeal input[type="checkbox"]:checked, [id="MealDiv"] input[type="checkbox"]:checked'
    ).length;
    return `${state.activeGroupId}|${state.activeRestId}|${weekKey}|${summaryItems.length}|${checkedCount}`;
  }

  let debounceTimer = null;
  function handleDomChange() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const sig = computeDomSignature();
      if (sig === state.lastDomSignature) return;
      state.lastDomSignature = sig;

      const { weekKey, dates } = Parser.parseWeekDates(document);

      // Ensure our panel wasn't wiped out when ASP.NET replaced partial HTML.
      if (!document.getElementById('utd-summary-panel')) {
        renderSummaryPanel();
      }

      if (weekKey && weekKey === state.completedWeekKey) {
        // Same week: just sync the active restaurant from live DOM and re-render from cache!
        syncActiveRestaurantFromDom();
        if (dates.length === 7) state.dates = dates;
        renderSummaryPanel();
        updateNativeSummaryGrid();
        saveSnapshotForPopup();
      } else {
        // Week changed or first load for this weekKey -> run cache check / scan.
        runScan({ forceRefresh: false });
      }
    }, 180);
  }

  function observePageUpdates() {
    const observer = new MutationObserver((mutations) => {
      // Ignore mutations inside our own summary panel or mini-grid controls.
      const relevant = mutations.some((m) => {
        const t = m.target;
        if (!t || !t.closest) return false;
        if (
          t.closest('#utd-summary-panel') ||
          t.closest('.utd-grid-controls') ||
          t.closest('.reservation-captcha') ||
          t.closest('.LBD_CaptchaDiv')
        ) {
          return false;
        }
        if (t.classList && t.classList.contains('utd-tooltip-rich')) return false;
        return true;
      });
      if (relevant) {
        handleDomChange();
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Also re-sync immediately after user toggles meal checkboxes or clicks native week links.
    document.addEventListener('change', (e) => {
      const target = e.target;
      if (
        target &&
        target.matches &&
        target.matches('.WeekMeal input[type="checkbox"], [id="MealDiv"] input[type="checkbox"]')
      ) {
        setTimeout(handleDomChange, 120);
      }
    });

    document.addEventListener('click', (e) => {
      const link = e.target && e.target.closest ? e.target.closest('a') : null;
      if (!link || link.closest('#utd-summary-panel')) return;
      const txt = Parser.cleanText(link.textContent);
      if (txt === 'این هفته') state.weekOffset = 0;
      else if (txt === 'هفته بعد') state.weekOffset += 1;
      else if (txt === 'هفته قبل') state.weekOffset -= 1;
    });
  }

  function registerMessageListener() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'UTD_GET_STATE') {
        sendResponse({
          weekKey: state.weekKey,
          dates: state.dates,
          reservations: state.reservations,
          groups: state.groups,
          disabledGroupNames: Array.from(state.disabledGroupNames),
          scanning: state.scanning,
          progressText: state.progressText
        });
        return true;
      }
      if (msg.type === 'UTD_FORCE_REFRESH') {
        runScan({ forceRefresh: true });
        sendResponse({ ok: true });
        return true;
      }
      if (msg.type === 'UTD_SETTINGS_CHANGED') {
        loadSettings().then(() => {
          runScan({ forceRefresh: true });
        });
        sendResponse({ ok: true });
        return true;
      }
    });
  }

  function injectFontFace() {
    if (document.getElementById('utd-font-face')) return;
    const fontUrl =
      typeof window.__UTD_FONT_DATA_URL__ === 'string' && window.__UTD_FONT_DATA_URL__
        ? window.__UTD_FONT_DATA_URL__
        : typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL
        ? chrome.runtime.getURL('fonts/Vazirmatn.woff2')
        : 'https://cdn.jsdelivr.net/gh/rastikerdar/vazirmatn@v33.003/fonts/webfonts/Vazirmatn%5Bwght%5D.woff2';
    const style = document.createElement('style');
    style.id = 'utd-font-face';
    style.textContent = `
      @font-face {
        font-family: 'UTDVazirmatn';
        src: url('${fontUrl}') format('woff2');
        font-weight: 100 900;
        font-style: normal;
        font-display: swap;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  async function init() {
    injectFontFace();
    await loadSettings();
    readActiveContext();
    if (state.groups.length === 0) return;

    window.__UTD_REFRESH__ = () => {
      const panel = document.getElementById('utd-summary-panel');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      runScan({ forceRefresh: true });
    };

    state.lastDomSignature = computeDomSignature();
    renderSummaryPanel();
    updateNativeSummaryGrid();
    observePageUpdates();
    registerMessageListener();
    runScan({ forceRefresh: false });
  }

  init();
})();

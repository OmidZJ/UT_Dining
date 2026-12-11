(function () {
  'use strict';

  const Parser = window.UTDiningParser;
  const DAY_NAMES = Parser.DAY_NAMES;
  const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

  const STORAGE_KEYS = {
    DISABLED_GROUP_NAMES: 'utd_disabled_group_names',
    LAST_SNAPSHOT: 'utd_last_snapshot'
  };

  let currentActiveTab = null;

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

  async function getActiveReservesTab() {
    if (!chrome?.tabs?.query) return null;
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab && tab.url && /^https:\/\/dining2\.ut\.ac\.ir\/Reserves/i.test(tab.url)) {
      return tab;
    }
    return null;
  }

  function renderState(snapshot, hasActiveTab) {
    const weekLabel = document.getElementById('week-label');
    const summaryEl = document.getElementById('summary-container');
    const filtersSection = document.getElementById('filters-section');
    const filtersList = document.getElementById('filters-list');
    const btnRefresh = document.getElementById('btn-refresh');

    if (!snapshot || !Array.isArray(snapshot.reservations)) {
      weekLabel.textContent = 'در انتظار باز کردن صفحه رزرو';
      summaryEl.innerHTML =
        '<div class="empty-msg">وارد صفحه <b>dining2.ut.ac.ir/Reserves</b> شوید تا رزروهای همه سلف‌ها یکجا نمایش داده شود.</div>';
      btnRefresh.disabled = !hasActiveTab;
      btnRefresh.textContent = '🔄 به‌روزرسانی';
      return;
    }

    const disabledSet = new Set((snapshot.disabledGroupNames || []).map(String));
    const visible = snapshot.reservations.filter((r) => !disabledSet.has(String(r.groupName)));

    const dates = snapshot.dates || [];
    const rangeText =
      dates.length >= 7
        ? `${toPersianDigits(dates[0])} تا ${toPersianDigits(dates[6])}`
        : snapshot.weekKey
        ? toPersianDigits(snapshot.weekKey)
        : 'هفته جاری';
    weekLabel.textContent = `${rangeText} — ${toPersianDigits(visible.length)} وعده رزروشده`;

    const isFreshScan = Boolean(snapshot.scanning) && hasActiveTab;
    if (isFreshScan) {
      btnRefresh.disabled = true;
      btnRefresh.textContent = 'در حال بررسی...';
    } else {
      btnRefresh.disabled = !hasActiveTab;
      btnRefresh.textContent = '🔄 به‌روزرسانی';
    }

    if (visible.length === 0) {
      summaryEl.innerHTML = '<div class="empty-msg">هیچ رزروی برای این هفته ثبت نشده است.</div>';
    } else {
      const nowInfo = Parser.getTehranNowInfo();
      const mealOrder = { breakfast: 0, lunch: 1, dinner: 2 };
      const byDay = Array.from({ length: 7 }, () => []);
      for (const r of visible) {
        if (r.dayIndex >= 0 && r.dayIndex <= 6) {
          byDay[r.dayIndex].push(r);
        }
      }

      summaryEl.innerHTML = DAY_NAMES.map((dayName, idx) => {
        const items = byDay[idx].sort(
          (a, b) => (mealOrder[a.mealKey] ?? 9) - (mealOrder[b.mealKey] ?? 9)
        );
        if (items.length === 0) return '';
        const dateStr = dates[idx] ? toPersianDigits(dates[idx]) : '';
        const itemsHtml = items
          .map((r) => {
            const foodStr =
              r.foods && r.foods.length > 0
                ? r.foods.map((f) => toPersianDigits(f.name)).join(' + ')
                : '';
            const disp = Parser.getDisplayStatus(r, nowInfo);
            return `
              <div class="meal-item meal-${escapeHtml(r.mealKey)}">
                <div class="meal-item-top">
                  <span class="meal-rest-title">${escapeHtml(r.mealLabel)} — ${escapeHtml(toPersianDigits(r.restName))}</span>
                  <span class="meal-status-pill status-${escapeHtml(disp.type)}">${escapeHtml(disp.label)}</span>
                </div>
                ${foodStr ? `<div class="meal-food">${escapeHtml(foodStr)}</div>` : ''}
              </div>
            `;
          })
          .join('');
        return `
          <div class="day-row">
            <div class="day-row-head">
              <span>${escapeHtml(dayName)}</span>
              <span class="day-row-date">${escapeHtml(dateStr)}</span>
            </div>
            ${itemsHtml}
          </div>
        `;
      })
        .filter(Boolean)
        .join('');
    }

    const groups = snapshot.groups || [];
    if (groups.length > 0) {
      filtersSection.hidden = false;
      filtersList.innerHTML = groups
        .map((g) => {
          const checked = !disabledSet.has(String(g.name)) ? 'checked' : '';
          return `
            <label class="filter-item">
              <input type="checkbox" data-group-name="${escapeHtml(g.name)}" ${checked} />
              <span>${escapeHtml(toPersianDigits(g.name))}</span>
            </label>
          `;
        })
        .join('');
    }
  }

  async function refreshFromTabOrStorage() {
    currentActiveTab = await getActiveReservesTab();
    let snapshot = null;
    if (currentActiveTab) {
      try {
        snapshot = await chrome.tabs.sendMessage(currentActiveTab.id, { type: 'UTD_GET_STATE' });
      } catch {
        snapshot = null;
      }
    }

    if (!snapshot) {
      const stored = await chrome.storage.local.get([STORAGE_KEYS.LAST_SNAPSHOT]);
      snapshot = stored[STORAGE_KEYS.LAST_SNAPSHOT] || null;
    }

    renderState(snapshot, Boolean(currentActiveTab));
  }

  async function init() {
    await refreshFromTabOrStorage();

    if (chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes[STORAGE_KEYS.LAST_SNAPSHOT]) {
          renderState(changes[STORAGE_KEYS.LAST_SNAPSHOT].newValue, Boolean(currentActiveTab));
        }
      });
    }

    const btnRefresh = document.getElementById('btn-refresh');
    btnRefresh.addEventListener('click', async () => {
      if (!currentActiveTab) return;
      btnRefresh.disabled = true;
      btnRefresh.textContent = 'در حال بررسی...';
      await chrome.tabs.sendMessage(currentActiveTab.id, { type: 'UTD_FORCE_REFRESH' }).catch(() => {});
    });

    document.getElementById('filters-list').addEventListener('change', async (e) => {
      const cb = e.target.closest('input[data-group-name]');
      if (!cb) return;
      const checkboxes = Array.from(document.querySelectorAll('#filters-list input[data-group-name]'));
      const disabled = checkboxes.filter((c) => !c.checked).map((c) => c.getAttribute('data-group-name'));
      await chrome.storage.local.set({ [STORAGE_KEYS.DISABLED_GROUP_NAMES]: disabled });
      if (currentActiveTab) {
        await chrome.tabs.sendMessage(currentActiveTab.id, { type: 'UTD_SETTINGS_CHANGED' }).catch(() => {});
      }
    });
  }

  init();
})();

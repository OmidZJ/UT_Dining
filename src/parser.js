(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.UTDiningParser = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const DAY_NAMES = [
    'شنبه',
    'یکشنبه',
    'دوشنبه',
    'سه شنبه',
    'چهارشنبه',
    'پنج شنبه',
    'جمعه'
  ];

  const MEALS = [
    { key: 'breakfast', label: 'صبحانه' },
    { key: 'lunch', label: 'ناهار' },
    { key: 'dinner', label: 'شام' }
  ];

  const STATUS_CLASS_MAP = [
    { cls: 'background-green', type: 'sent', defaultText: 'فرستاده شده' },
    { cls: 'background-blue', type: 'pending', defaultText: 'فرستاده نشده' },
    { cls: 'background-orange', type: 'received', defaultText: 'دریافت شده' },
    { cls: 'background-red', type: 'danger', defaultText: 'عدم دریافت / اخطار' }
  ];

  function normalizeDigits(str) {
    if (!str) return '';
    return String(str)
      .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
      .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
  }

  function cleanText(str) {
    if (!str) return '';
    return String(str)
      .replace(/[\u200e\u200f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function detectMeal(text) {
    const t = cleanText(text);
    if (!t) return null;
    if (t.includes('صبحانه')) return MEALS[0];
    if (t.includes('ناهار')) return MEALS[1];
    if (t.includes('شام')) return MEALS[2];
    return null;
  }

  function hasLabelText(el, keyword) {
    if (!el) return false;
    const formGroup = el.closest ? el.closest('.form-group') : null;
    if (formGroup) {
      const lbl = formGroup.querySelector('label');
      if (lbl && cleanText(lbl.textContent).includes(keyword)) {
        return true;
      }
    }
    let cur = el;
    for (let depth = 0; depth < 2 && cur; depth++) {
      if (cur.previousElementSibling) {
        const prevTxt = cleanText(cur.previousElementSibling.textContent);
        if (prevTxt.includes(keyword)) return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  /**
   * Finds the Person Group and Restaurant <select> elements on /Reserves.
   */
  function findControls(doc) {
    const byIdGroup = doc.getElementById ? doc.getElementById('PersonGroup') : null;
    const byIdRest = doc.getElementById ? doc.getElementById('Restaurant') : null;
    if (byIdGroup && byIdRest) {
      return { groupSelect: byIdGroup, restSelect: byIdRest };
    }

    const selects = Array.from(doc.querySelectorAll('select')).filter((sel) => {
      if (sel.classList.contains('dietTypeSelect')) return false;
      if (sel.closest('#MealDiv')) return false;
      if (sel.closest('#utd-summary-panel')) return false;
      return true;
    });

    let groupSelect = byIdGroup || null;
    let restSelect = byIdRest || null;

    for (const sel of selects) {
      if (sel === groupSelect || sel === restSelect) continue;
      if (sel.id && doc.querySelector(`label[for="${CSS.escape(sel.id)}"]`)) {
        const lbl = cleanText(doc.querySelector(`label[for="${CSS.escape(sel.id)}"]`).textContent);
        if (!groupSelect && lbl.includes('گروه')) {
          groupSelect = sel;
          continue;
        }
        if (!restSelect && lbl.includes('رستوران')) {
          restSelect = sel;
          continue;
        }
      }
      if (!groupSelect && hasLabelText(sel, 'گروه افراد')) {
        groupSelect = sel;
        continue;
      }
      if (!restSelect && hasLabelText(sel, 'رستوران')) {
        restSelect = sel;
      }
    }

    if (!groupSelect && selects.length >= 1) {
      groupSelect = selects.find((s) => s !== restSelect) || selects[0];
    }
    if (!restSelect && selects.length >= 2) {
      restSelect = selects.find((s) => s !== groupSelect) || selects[1];
    }

    return { groupSelect, restSelect };
  }

  function extractStudentKey(doc) {
    const headerText = normalizeDigits(cleanText(doc.body ? doc.body.textContent.slice(0, 600) : ''));
    const match = headerText.match(/\b\d{6,12}\b/);
    return match ? match[0] : 'default';
  }

  function getSelectOptions(selectEl) {
    if (!selectEl) return [];
    return Array.from(selectEl.options)
      .map((opt) => ({
        id: cleanText(opt.value),
        name: cleanText(opt.textContent)
      }))
      .filter((o) => o.id && o.id !== '-1' && o.id !== '0' && o.name !== 'انتخاب');
  }

  /**
   * Extracts the 7 Jalali week dates (Saturday..Friday) from a document or partial HTML.
   */
  function parseWeekDates(doc) {
    const dates = [];
    const dateContainers = doc.querySelectorAll('.backWeek1, .dayContainer .date, .dayContainer');
    for (const el of dateContainers) {
      if (el.closest('#utd-summary-panel')) continue;
      const m = normalizeDigits(el.textContent).match(/\b(1[34]\d{2}\/\d{1,2}\/\d{1,2})\b/);
      if (m && !dates.includes(m[1])) {
        dates.push(m[1]);
      }
      if (dates.length === 7) break;
    }

    if (dates.length < 7) {
      const headers = doc.querySelectorAll('table th, table td');
      for (const cell of headers) {
        if (cell.closest('.summeryTable') || cell.closest('#utd-summary-panel')) continue;
        const text = cleanText(normalizeDigits(cell.textContent));
        if (text.length > 40) continue;
        const m = text.match(/\b(1[34]\d{2}\/\d{1,2}\/\d{1,2})\b/);
        if (m && !dates.includes(m[1])) {
          dates.push(m[1]);
        }
        if (dates.length === 7) break;
      }
    }

    return {
      weekKey: dates[0] || '',
      dates
    };
  }

  /**
   * Parses the native mini grid (<table class="summeryTable reserveFoodMeal">).
   */
  function parseSummaryTable(doc) {
    const table = doc.querySelector('table.summeryTable.reserveFoodMeal, table.summeryTable');
    if (!table) return [];

    const items = [];
    const rows = Array.from(table.querySelectorAll('tr'));
    for (const row of rows) {
      const mealCell = row.querySelector('td.TimeMeal');
      const meal = detectMeal(mealCell ? mealCell.textContent : '');
      if (!meal) continue;

      const dayCells = Array.from(row.querySelectorAll('td.summeryTd'));
      dayCells.forEach((cell, dayIndex) => {
        if (dayIndex > 6) return;

        // Read preserved native class/tooltip when inspecting a live DOM cell already enhanced by us.
        const isEnhanced = cell.hasAttribute('data-utd-init');
        const nativeClassStr = isEnhanced
          ? cell.getAttribute('data-utd-native-class') || ''
          : null;
        const hasClass = (cls) =>
          isEnhanced
            ? nativeClassStr.split(/\s+/).includes(cls)
            : cell.classList.contains(cls);

        const tooltipEl = cell.querySelector('.mytooltiptext');
        const tooltipText = cleanText(
          isEnhanced
            ? cell.getAttribute('data-utd-native-tip') || ''
            : tooltipEl
            ? tooltipEl.textContent
            : cell.textContent
        );

        let statusInfo = null;
        for (const entry of STATUS_CLASS_MAP) {
          if (hasClass(entry.cls)) {
            statusInfo = entry;
            break;
          }
        }

        const isReserved = Boolean(statusInfo) || (tooltipText && tooltipText !== 'خالی');
        if (!isReserved) return;

        items.push({
          mealKey: meal.key,
          mealLabel: meal.label,
          dayIndex,
          statusType: statusInfo ? statusInfo.type : 'other',
          statusText: tooltipText || (statusInfo ? statusInfo.defaultText : 'رزرو شده')
        });
      });
    }

    return items;
  }

  function extractFoodFromCheckbox(cb) {
    const container =
      cb.closest('.foodOptionContainer') ||
      cb.parentElement ||
      cb.closest('label');
    if (!container) return { name: '', price: '', isLocked: false };

    const nameEl =
      container.querySelector('.foodOptionName') ||
      container.querySelector('label.reserveFoodCheckBox') ||
      container.querySelector('label') ||
      (cb.nextElementSibling && cb.nextElementSibling.tagName === 'LABEL' ? cb.nextElementSibling : null);

    let name = '';
    const sourceEl = nameEl || container;
    if (sourceEl.classList && sourceEl.classList.contains('foodOptionName')) {
      name = cleanText(sourceEl.textContent);
    } else if (typeof sourceEl.cloneNode === 'function') {
      const clone = sourceEl.cloneNode(true);
      if (clone.querySelectorAll) {
        clone
          .querySelectorAll('input, select, .price, .foodPrice, .reserveFoodType')
          .forEach((n) => n.remove());
      }
      name = cleanText(clone.textContent);
    } else {
      name = cleanText(sourceEl.textContent);
    }

    const fullNorm = normalizeDigits(cleanText(container.textContent || sourceEl.textContent));
    const priceMatch = fullNorm.match(/(\d{1,3}(?:,\d{3})+|\d{4,})\s*(?:ریال)?\s*$/);
    const price = priceMatch ? priceMatch[1] : '';

    if (price && name.endsWith(price)) {
      name = cleanText(name.slice(0, -price.length));
    }
    name = name.replace(/\s*\d{1,3}(?:,\d{3})+\s*$/, '').trim();

    return {
      name,
      price,
      isLocked: Boolean(cb.disabled || cb.hasAttribute('disabled'))
    };
  }

  /**
   * Parses checked food items from the main meal schedule (both div.WeekMeal grid and table fallback).
   */
  function parseMealTable(doc) {
    const items = [];
    const handledCheckboxes = new Set();

    // 1. Primary desktop layout on dining2.ut.ac.ir: float-based rows with 1 .TimeMeal + 7 sibling div.WeekMeal columns.
    // Ignore the responsive mobile layout (which puts 1 .WeekMeal per meal inside .dayContainer blocks).
    const dayCols = Array.from(doc.querySelectorAll('.WeekMeal')).filter(
      (col) => !col.closest('#utd-summary-panel') && !col.closest('.summeryTable')
    );

    if (dayCols.length > 0) {
      const rowGroups = new Map();
      for (const col of dayCols) {
        const rowEl = col.parentElement;
        if (!rowEl) continue;
        if (!rowGroups.has(rowEl)) rowGroups.set(rowEl, []);
        rowGroups.get(rowEl).push(col);
      }

      for (const [rowEl, cols] of rowGroups.entries()) {
        // Track all checkboxes inside .WeekMeal (including mobile) so fallback won't re-process them.
        cols.forEach((col) => {
          col.querySelectorAll('input[type="checkbox"]').forEach((cb) => handledCheckboxes.add(cb));
        });

        // Skip mobile rows (1 col per meal, or inside/containing .dayContainer, or multiple .TimeMeal blocks).
        if (
          cols.length < 2 ||
          rowEl.querySelector('.dayContainer') ||
          rowEl.closest('.dayContainer') ||
          rowEl.querySelectorAll('.TimeMeal').length > 1
        ) {
          continue;
        }

        const mealLabelNode = rowEl.querySelector('.TimeMeal') || rowEl.querySelector('.reserveFoodMeal');
        const meal = detectMeal(mealLabelNode ? mealLabelNode.textContent : '') || MEALS[1];

        cols.forEach((col, dayIndex) => {
          if (dayIndex > 6) return;
          const cbs = Array.from(col.querySelectorAll('input[type="checkbox"]')).filter(
            (cb) => cb.checked || cb.hasAttribute('checked')
          );
          for (const cb of cbs) {
            const food = extractFoodFromCheckbox(cb);
            items.push({
              mealKey: meal.key,
              mealLabel: meal.label,
              dayIndex,
              food
            });
          }
        });
      }
    }

    // 2. Table-based fallback for any checkboxes outside .WeekMeal / #MealDiv
    const remainingCheckboxes = Array.from(doc.querySelectorAll('input[type="checkbox"]')).filter(
      (cb) =>
        !handledCheckboxes.has(cb) &&
        !cb.closest('#utd-summary-panel') &&
        !cb.closest('.summeryTable') &&
        (cb.checked || cb.hasAttribute('checked'))
    );

    if (remainingCheckboxes.length === 0) return items;

    const tableMealCache = new WeakMap();
    function getRowMeal(tr) {
      const table = tr.closest('table');
      if (!table) return detectMeal(tr.textContent);
      let rowMap = tableMealCache.get(table);
      if (!rowMap) {
        rowMap = new Map();
        let currentMeal = null;
        for (const r of Array.from(table.querySelectorAll('tr'))) {
          const firstCell = r.cells && r.cells[0];
          const explicitMeal =
            detectMeal(r.querySelector('.TimeMeal')?.textContent) ||
            detectMeal(firstCell?.textContent);
          if (explicitMeal) currentMeal = explicitMeal;
          rowMap.set(r, currentMeal);
        }
        tableMealCache.set(table, rowMap);
      }
      return rowMap.get(tr) || null;
    }

    for (const cb of remainingCheckboxes) {
      const cell = cb.closest('td, th');
      const row = cb.closest('tr');
      if (!cell || !row) continue;

      let meal = getRowMeal(row);
      if (!meal) {
        const mealSection = cb.closest('[data-meal]');
        if (mealSection) meal = detectMeal(mealSection.getAttribute('data-meal'));
      }
      if (!meal) meal = MEALS[1];

      const rowCells = Array.from(row.cells);
      const cellPos = rowCells.indexOf(cell);
      let dayIndex = -1;

      if (rowCells.length >= 7) {
        const offset = rowCells.length - 7;
        dayIndex = cellPos - offset;
      }
      if (dayIndex < 0 || dayIndex > 6) continue;

      const food = extractFoodFromCheckbox(cb);
      items.push({
        mealKey: meal.key,
        mealLabel: meal.label,
        dayIndex,
        food
      });
    }

    return items;
  }

  /**
   * Parses a GetReservePage HTML string or live Document into normalized reservation entries.
   */
  function parseReserveDocument(doc, meta) {
    const { weekKey, dates } = parseWeekDates(doc);
    const summaryItems = parseSummaryTable(doc);
    const foodItems = parseMealTable(doc);

    const bySlot = new Map();

    for (const s of summaryItems) {
      const slotKey = `${s.mealKey}:${s.dayIndex}`;
      bySlot.set(slotKey, {
        groupId: meta.groupId,
        groupName: meta.groupName,
        restId: meta.restId,
        restName: meta.restName,
        mealKey: s.mealKey,
        mealLabel: s.mealLabel,
        dayIndex: s.dayIndex,
        dayName: DAY_NAMES[s.dayIndex] || '',
        date: dates[s.dayIndex] || '',
        statusType: s.statusType,
        statusText: s.statusText,
        foods: []
      });
    }

    for (const f of foodItems) {
      const slotKey = `${f.mealKey}:${f.dayIndex}`;
      if (!bySlot.has(slotKey)) {
        bySlot.set(slotKey, {
          groupId: meta.groupId,
          groupName: meta.groupName,
          restId: meta.restId,
          restName: meta.restName,
          mealKey: f.mealKey,
          mealLabel: f.mealLabel,
          dayIndex: f.dayIndex,
          dayName: DAY_NAMES[f.dayIndex] || '',
          date: dates[f.dayIndex] || '',
          statusType: f.food.isLocked ? 'sent' : 'pending',
          statusText: f.food.isLocked ? 'فرستاده شده' : 'فرستاده نشده',
          foods: []
        });
      }
      const slotFoods = bySlot.get(slotKey).foods;
      if (f.food.name && !slotFoods.some((existing) => existing.name === f.food.name)) {
        slotFoods.push(f.food);
      }
    }

    return {
      weekKey,
      dates,
      reservations: Array.from(bySlot.values())
    };
  }

  function parseReserveHtml(html, meta) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    return parseReserveDocument(doc, meta);
  }

  function padJalaliDate(dateStr) {
    const norm = normalizeDigits(dateStr);
    const parts = norm.split('/');
    if (parts.length !== 3) return norm;
    return `${parts[0]}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
  }

  function getTehranNowInfo(now = new Date()) {
    try {
      const dateParts = new Intl.DateTimeFormat('en-u-ca-persian', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(now);
      const map = Object.fromEntries(dateParts.map((p) => [p.type, p.value]));
      const todayJalali = `${normalizeDigits(map.year)}/${normalizeDigits(map.month).padStart(2, '0')}/${normalizeDigits(map.day).padStart(2, '0')}`;

      const hourPart = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Tehran',
        hour: '2-digit',
        hour12: false
      }).format(now);
      const hour = Number(normalizeDigits(hourPart)) % 24;
      return { todayJalali, hour };
    } catch {
      return { todayJalali: '', hour: 12 };
    }
  }

  const MEAL_END_HOURS = {
    breakfast: 11,
    lunch: 16,
    dinner: 23
  };

  /**
   * Maps raw UT status + reservation date/meal into student-intuitive display state:
   * - received (green): picked up / eaten
   * - missed (red): past/expired 'فرستاده شده' or 'danger' not received
   * - sent (amber): upcoming/today 'فرستاده شده' awaiting pickup
   * - pending (blue): 'فرستاده نشده' editable reservation
   */
  function getDisplayStatus(reservation, nowInfo = null) {
    const rawType = reservation.statusType || 'other';
    const rawText = reservation.statusText || '';

    if (rawType === 'received') {
      return { type: 'received', label: rawText || 'دریافت شده' };
    }
    if (rawType === 'danger') {
      return { type: 'missed', label: rawText || 'دریافت نشده' };
    }
    if (rawType === 'pending') {
      return { type: 'pending', label: rawText || 'فرستاده نشده' };
    }
    if (rawType === 'sent') {
      const info = nowInfo || getTehranNowInfo();
      const resDate = padJalaliDate(reservation.date || '');
      if (info.todayJalali && resDate) {
        if (resDate < info.todayJalali) {
          return { type: 'missed', label: 'دریافت نشده' };
        }
        const cutoff = MEAL_END_HOURS[reservation.mealKey] ?? 16;
        if (resDate === info.todayJalali && info.hour >= cutoff) {
          return { type: 'missed', label: 'دریافت نشده' };
        }
      }
      return { type: 'sent', label: 'در انتظار تحویل' };
    }
    return { type: 'other', label: rawText || 'رزرو شده' };
  }

  return {
    DAY_NAMES,
    MEALS,
    normalizeDigits,
    cleanText,
    detectMeal,
    findControls,
    extractStudentKey,
    getSelectOptions,
    parseWeekDates,
    parseSummaryTable,
    parseMealTable,
    parseReserveDocument,
    parseReserveHtml,
    padJalaliDate,
    getTehranNowInfo,
    getDisplayStatus
  };
});

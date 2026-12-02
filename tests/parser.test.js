'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Parser = require('../src/parser.js');

function makeElement({ tagName = 'div', textContent = '', classList = [], attrs = {}, children = [], cells = null, checked = false, disabled = false, options = null, value = '', id = '' } = {}) {
  const clsSet = new Set(classList);
  const attrMap = { ...attrs };
  if (checked) attrMap.checked = 'checked';
  if (disabled) attrMap.disabled = 'disabled';

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    value,
    checked,
    disabled,
    textContent,
    children,
    options: options || [],
    cells: cells || [],
    parentElement: null,
    previousElementSibling: null,
    classList: {
      contains: (c) => clsSet.has(c),
      add: (c) => clsSet.add(c),
      remove: (c) => clsSet.delete(c)
    },
    hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrMap, name),
    getAttribute: (name) => attrMap[name] ?? null,
    closest: (selector) => {
      const parts = selector.split(',').map((s) => s.trim());
      let cur = el;
      while (cur) {
        for (const p of parts) {
          if (p.startsWith('.') && cur.classList.contains(p.slice(1))) return cur;
          if (p.startsWith('#') && cur.id === p.slice(1)) return cur;
          if (cur.tagName.toLowerCase() === p.toLowerCase()) return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector: (selector) => {
      const all = el.querySelectorAll(selector);
      return all[0] || null;
    },
    querySelectorAll: (selector) => {
      const parts = selector.split(',').map((s) => s.trim());
      const matches = [];
      function matchesPart(node, p) {
        if (!node) return false;
        if (p === '.backWeek1') return node.classList.contains('backWeek1');
        if (p === '.WeekMeal') return node.classList.contains('WeekMeal');
        if (p === '[id="MealDiv"]') return node.id === 'MealDiv';
        if (p === '.TimeMeal') return node.classList.contains('TimeMeal');
        if (p === '.reserveFoodMeal') return node.classList.contains('reserveFoodMeal');
        if (p === 'label.reserveFoodCheckBox') {
          return node.tagName === 'LABEL' && node.classList.contains('reserveFoodCheckBox');
        }
        if (p === '.dayContainer .date') {
          return node.classList.contains('date') && Boolean(node.closest('.dayContainer'));
        }
        if (p === 'table.summeryTable.reserveFoodMeal') {
          return node.tagName === 'TABLE' && node.classList.contains('summeryTable') && node.classList.contains('reserveFoodMeal');
        }
        if (p === 'table.summeryTable') {
          return node.tagName === 'TABLE' && node.classList.contains('summeryTable');
        }
        if (p === 'td.TimeMeal') {
          return node.tagName === 'TD' && node.classList.contains('TimeMeal');
        }
        if (p === 'td.summeryTd') {
          return node.tagName === 'TD' && node.classList.contains('summeryTd');
        }
        if (p === 'input[type="checkbox"]') {
          return node.tagName === 'INPUT' && node.getAttribute('type') === 'checkbox';
        }
        if (p.startsWith('.')) return node.classList.contains(p.slice(1));
        if (p.startsWith('#')) return node.id === p.slice(1);
        return node.tagName.toLowerCase() === p.toLowerCase();
      }
      function walk(node) {
        for (const child of node.children || []) {
          if (parts.some((p) => matchesPart(child, p))) {
            matches.push(child);
          }
          walk(child);
        }
      }
      walk(el);
      return matches;
    },
    cloneNode: () => {
      const stripSelectors = [];
      return {
        get textContent() {
          if (stripSelectors.includes('.reserveFoodType')) {
            return el.textContent.replace(/\s*\d{1,3}(?:,\d{3})+\s*/g, ' ').trim();
          }
          return el.textContent;
        },
        querySelectorAll: (sel) => {
          return [
            {
              remove: () => {
                if (sel.includes('.reserveFoodType')) stripSelectors.push('.reserveFoodType');
              }
            }
          ];
        }
      };
    }
  };

  for (let i = 0; i < children.length; i++) {
    children[i].parentElement = el;
    if (i > 0) children[i].previousElementSibling = children[i - 1];
  }
  return el;
}

test('normalizeDigits converts Persian and Arabic digits to ASCII', () => {
  assert.equal(Parser.normalizeDigits('۱۴۰۵/۰۹/۱۴'), '1405/09/14');
  assert.equal(Parser.normalizeDigits('٣٥٠,٠٠٠'), '350,000');
});

test('parseSummaryTable extracts reserved slots with status classes and tooltips', () => {
  const makeCell = (classes, tipText) => {
    const span = makeElement({ tagName: 'span', classList: ['mytooltiptext'], textContent: tipText });
    return makeElement({ tagName: 'td', classList: ['summeryTd', 'mytooltip', ...classes], children: [span] });
  };

  const lunchCells = [
    makeCell(['background-green'], 'فرستاده شده'),
    makeCell([], 'خالی'),
    makeCell(['background-blue'], 'فرستاده نشده'),
    makeCell([], 'خالی'),
    makeCell([], 'خالی'),
    makeCell([], 'خالی'),
    makeCell([], 'خالی')
  ];
  const dinnerCells = [
    makeCell([], 'خالی'),
    makeCell(['background-blue'], 'فرستاده نشده'),
    makeCell(['background-orange'], 'دریافت شده'),
    makeCell([], 'خالی'),
    makeCell([], 'خالی'),
    makeCell([], 'خالی'),
    makeCell([], 'خالی')
  ];

  const lunchRow = makeElement({
    tagName: 'tr',
    children: [makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: 'ناهار' }), ...lunchCells]
  });
  const dinnerRow = makeElement({
    tagName: 'tr',
    children: [makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: 'شام' }), ...dinnerCells]
  });

  const table = makeElement({
    tagName: 'table',
    classList: ['summeryTable', 'reserveFoodMeal'],
    children: [lunchRow, dinnerRow]
  });
  const doc = makeElement({ tagName: 'div', children: [table] });

  const items = Parser.parseSummaryTable(doc);
  assert.equal(items.length, 4);
  assert.deepEqual(items[0], {
    mealKey: 'lunch',
    mealLabel: 'ناهار',
    dayIndex: 0,
    statusType: 'sent',
    statusText: 'فرستاده شده'
  });
  assert.deepEqual(items[1], {
    mealKey: 'lunch',
    mealLabel: 'ناهار',
    dayIndex: 2,
    statusType: 'pending',
    statusText: 'فرستاده نشده'
  });
  assert.deepEqual(items[2], {
    mealKey: 'dinner',
    mealLabel: 'شام',
    dayIndex: 1,
    statusType: 'pending',
    statusText: 'فرستاده نشده'
  });
  assert.deepEqual(items[3], {
    mealKey: 'dinner',
    mealLabel: 'شام',
    dayIndex: 2,
    statusType: 'received',
    statusText: 'دریافت شده'
  });
});

test('parseReserveDocument merges summary grid, week dates, and checked meal food names', () => {
  const dates = ['۱۴۰۵/۰۹/۱۴', '۱۴۰۵/۰۹/۱۵', '۱۴۰۵/۰۹/۱۶', '۱۴۰۵/۰۹/۱۷', '۱۴۰۵/۰۹/۱۸', '۱۴۰۵/۰۹/۱۹', '۱۴۰۵/۰۹/۲۰'];
  const dayContainers = dates.map((d) =>
    makeElement({
      tagName: 'div',
      classList: ['dayContainer'],
      children: [makeElement({ tagName: 'div', classList: ['date'], textContent: d })]
    })
  );

  // Summary grid: Sunday (idx 1) lunch pending
  const summaryCells = Array.from({ length: 7 }, (_, i) => {
    const tip = makeElement({
      tagName: 'span',
      classList: ['mytooltiptext'],
      textContent: i === 1 ? 'فرستاده نشده' : 'خالی'
    });
    return makeElement({
      tagName: 'td',
      classList: i === 1 ? ['summeryTd', 'background-blue', 'mytooltip'] : ['summeryTd', 'mytooltip'],
      children: [tip]
    });
  });
  const summaryRow = makeElement({
    tagName: 'tr',
    children: [makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: 'ناهار' }), ...summaryCells]
  });
  const summaryTable = makeElement({
    tagName: 'table',
    classList: ['summeryTable', 'reserveFoodMeal'],
    children: [summaryRow]
  });

  // Meal table: 8 cells (label + 7 days), Sunday has checked food
  const checkedCb = makeElement({
    tagName: 'input',
    attrs: { type: 'checkbox' },
    checked: true
  });
  const foodNameEl = makeElement({
    tagName: 'span',
    classList: ['foodOptionName'],
    textContent: 'چلو خورش قیمه سیب زمینی'
  });
  const foodContainer = makeElement({
    tagName: 'div',
    classList: ['foodOptionContainer'],
    textContent: 'چلو خورش قیمه سیب زمینی ۳۵۰,۰۰۰',
    children: [checkedCb, foodNameEl]
  });

  const mealTds = [
    makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: 'ناهار' }),
    makeElement({ tagName: 'td' }),
    makeElement({ tagName: 'td', children: [foodContainer] }),
    makeElement({ tagName: 'td' }),
    makeElement({ tagName: 'td' }),
    makeElement({ tagName: 'td' }),
    makeElement({ tagName: 'td' }),
    makeElement({ tagName: 'td' })
  ];
  const mealRow = makeElement({ tagName: 'tr', cells: mealTds, children: mealTds });
  const mealTable = makeElement({ tagName: 'table', children: [mealRow] });
  const mealDiv = makeElement({ tagName: 'div', id: 'MealDiv', children: [...dayContainers, mealTable] });

  const doc = makeElement({
    tagName: 'div',
    children: [summaryTable, mealDiv]
  });

  const result = Parser.parseReserveDocument(doc, {
    groupId: '3',
    groupName: 'دانشکده علوم',
    restId: '34',
    restName: 'دانشکده-سلف فیزیک'
  });

  assert.equal(result.weekKey, '1405/09/14');
  assert.equal(result.dates.length, 7);
  assert.equal(result.reservations.length, 1);
  assert.equal(result.reservations[0].dayIndex, 1);
  assert.equal(result.reservations[0].dayName, 'یکشنبه');
  assert.equal(result.reservations[0].date, '1405/09/15');
  assert.equal(result.reservations[0].restName, 'دانشکده-سلف فیزیک');
  assert.equal(result.reservations[0].foods[0].name, 'چلو خورش قیمه سیب زمینی');
  assert.equal(result.reservations[0].foods[0].price, '350,000');
});

test('findControls distinguishes #PersonGroup and #Restaurant inside shared wrapper', () => {
  const personSelect = makeElement({ tagName: 'select', id: 'PersonGroup' });
  const restSelect = makeElement({ tagName: 'select', id: 'Restaurant' });
  const col1 = makeElement({
    tagName: 'div',
    classList: ['form-group'],
    textContent: 'گروه افراد',
    children: [makeElement({ tagName: 'label', textContent: 'گروه افراد' }), personSelect]
  });
  const col2 = makeElement({
    tagName: 'div',
    classList: ['form-group'],
    textContent: 'رستوران',
    children: [makeElement({ tagName: 'label', textContent: 'رستوران' }), restSelect]
  });
  const wrapper = makeElement({
    tagName: 'div',
    textContent: 'گروه افراد رستوران',
    children: [col1, col2]
  });
  wrapper.getElementById = (id) => (id === 'PersonGroup' ? personSelect : id === 'Restaurant' ? restSelect : null);

  const found = Parser.findControls(wrapper);
  assert.equal(found.groupSelect, personSelect);
  assert.equal(found.restSelect, restSelect);
});

test('parseSummaryTable ignores utd-other-* enhancements and rich tooltips via data-utd-init', () => {
  const richTip = makeElement({
    tagName: 'span',
    classList: ['mytooltiptext', 'utd-tooltip-rich'],
    textContent: '★ [سلف فعلی] سلف فیزیک\n• سلف کوی'
  });
  const otherOnlyCell = makeElement({
    tagName: 'td',
    classList: ['summeryTd', 'mytooltip', 'utd-other-pending'],
    attrs: {
      'data-utd-init': '1',
      'data-utd-native-class': 'summeryTd mytooltip',
      'data-utd-native-tip': 'خالی'
    },
    children: [richTip]
  });
  const currentCell = makeElement({
    tagName: 'td',
    classList: ['summeryTd', 'background-blue', 'mytooltip', 'utd-has-multi'],
    attrs: {
      'data-utd-init': '1',
      'data-utd-native-class': 'summeryTd background-blue mytooltip',
      'data-utd-native-tip': 'فرستاده نشده'
    },
    children: [richTip]
  });

  const row = makeElement({
    tagName: 'tr',
    children: [
      makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: 'ناهار' }),
      otherOnlyCell,
      currentCell
    ]
  });
  const table = makeElement({ tagName: 'table', classList: ['summeryTable', 'reserveFoodMeal'], children: [row] });
  const doc = makeElement({ tagName: 'div', children: [table] });

  const items = Parser.parseSummaryTable(doc);
  assert.equal(items.length, 1);
  assert.equal(items[0].dayIndex, 1);
  assert.equal(items[0].statusType, 'pending');
  assert.equal(items[0].statusText, 'فرستاده نشده');
});

test('parseReserveDocument extracts food names from div.WeekMeal / duplicate #MealDiv layout', () => {
  const dates = ['۱۴۰۵/۰۹/۰۷', '۱۴۰۵/۰۹/۰۸', '۱۴۰۵/۰۹/۰۹', '۱۴۰۵/۰۹/۱۰', '۱۴۰۵/۰۹/۱۱', '۱۴۰۵/۰۹/۱۲', '۱۴۰۵/۰۹/۱۳'];
  const headerCols = dates.map((d, i) =>
    makeElement({ tagName: 'div', classList: ['backWeek1'], textContent: `${Parser.DAY_NAMES[i]} ${d}` })
  );

  // Summary grid: Saturday (idx 0) lunch sent
  const summaryCells = Array.from({ length: 7 }, (_, i) =>
    makeElement({
      tagName: 'td',
      classList: i === 0 ? ['summeryTd', 'background-green', 'mytooltip'] : ['summeryTd', 'mytooltip'],
      children: [
        makeElement({
          tagName: 'span',
          classList: ['mytooltiptext'],
          textContent: i === 0 ? 'فرستاده شده' : 'خالی'
        })
      ]
    })
  );
  const summaryTable = makeElement({
    tagName: 'table',
    classList: ['summeryTable', 'reserveFoodMeal'],
    children: [
      makeElement({
        tagName: 'tr',
        children: [makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: 'ناهار' }), ...summaryCells]
      })
    ]
  });

  // Float-based div#MealDiv.WeekMeal grid (7 columns, all sharing id="MealDiv")
  const satCheckbox = makeElement({
    tagName: 'input',
    attrs: { type: 'checkbox' },
    checked: true,
    disabled: true
  });
  const satLabel = makeElement({
    tagName: 'label',
    classList: ['reserveFoodCheckBox'],
    textContent: 'چلو خورش کرفس+میوه 350,000',
    children: [makeElement({ tagName: 'span', classList: ['reserveFoodType'], textContent: '350,000' })]
  });
  const satOptionWrap = makeElement({ tagName: 'div', children: [satCheckbox, satLabel] });

  const weekMealCols = Array.from({ length: 7 }, (_, i) =>
    makeElement({
      tagName: 'div',
      id: 'MealDiv',
      classList: ['WeekMeal'],
      children: i === 0 ? [satOptionWrap] : []
    })
  );

  const lunchRowDiv = makeElement({
    tagName: 'div',
    children: [
      makeElement({
        tagName: 'div',
        classList: ['reserveFoodMeal'],
        children: [makeElement({ tagName: 'span', classList: ['TimeMeal'], textContent: 'ناهار' })]
      }),
      ...weekMealCols
    ]
  });

  const doc = makeElement({
    tagName: 'div',
    children: [summaryTable, ...headerCols, lunchRowDiv]
  });

  const result = Parser.parseReserveDocument(doc, {
    groupId: '3',
    groupName: 'دانشکده علوم',
    restId: '27',
    restName: 'دانشکده-سلف علوم'
  });

  assert.equal(result.weekKey, '1405/09/07');
  assert.equal(result.reservations.length, 1);
  assert.equal(result.reservations[0].dayIndex, 0);
  assert.equal(result.reservations[0].foods.length, 1);
  assert.equal(result.reservations[0].foods[0].name, 'چلو خورش کرفس+میوه');
  assert.equal(result.reservations[0].foods[0].price, '350,000');
  assert.equal(result.reservations[0].foods[0].isLocked, true);
});

test('parseReserveDocument ignores responsive mobile .dayContainer duplicate .WeekMeal blocks', () => {
  const dates = ['۱۴۰۵/۰۹/۱۴', '۱۴۰۵/۰۹/۱۵', '۱۴۰۵/۰۹/۱۶', '۱۴۰۵/۰۹/۱۷', '۱۴۰۵/۰۹/۱۸', '۱۴۰۵/۰۹/۱۹', '۱۴۰۵/۰۹/۲۰'];
  const headerCols = dates.map((d, i) =>
    makeElement({ tagName: 'div', classList: ['backWeek1'], textContent: `${Parser.DAY_NAMES[i]} ${d}` })
  );

  // Genuine reservations: Thu (idx 5) lunch + Sat (idx 0) dinner + Mon (idx 2) dinner
  const makeSummaryRow = (label, activeIndices) =>
    makeElement({
      tagName: 'tr',
      children: [
        makeElement({ tagName: 'td', classList: ['TimeMeal'], textContent: label }),
        ...Array.from({ length: 7 }, (_, i) =>
          makeElement({
            tagName: 'td',
            classList: activeIndices.includes(i)
              ? ['summeryTd', 'background-blue', 'mytooltip']
              : ['summeryTd', 'mytooltip'],
            children: [
              makeElement({
                tagName: 'span',
                classList: ['mytooltiptext'],
                textContent: activeIndices.includes(i) ? 'فرستاده نشده' : 'خالی'
              })
            ]
          })
        )
      ]
    });

  const summaryTable = makeElement({
    tagName: 'table',
    classList: ['summeryTable', 'reserveFoodMeal'],
    children: [makeSummaryRow('ناهار', [5]), makeSummaryRow('شام', [0, 2])]
  });

  const makeCheckedOption = (text) =>
    makeElement({
      tagName: 'div',
      children: [
        makeElement({ tagName: 'input', attrs: { type: 'checkbox' }, checked: true }),
        makeElement({
          tagName: 'label',
          classList: ['reserveFoodCheckBox'],
          textContent: `${text} 350,000`,
          children: [makeElement({ tagName: 'span', classList: ['reserveFoodType'], textContent: '350,000' })]
        })
      ]
    });

  // Desktop 7-col lunch & dinner rows
  const desktopLunchRow = makeElement({
    tagName: 'div',
    children: [
      makeElement({ tagName: 'div', classList: ['reserveFoodMeal'], children: [makeElement({ tagName: 'span', classList: ['TimeMeal'], textContent: 'ناهار' })] }),
      ...Array.from({ length: 7 }, (_, i) =>
        makeElement({ tagName: 'div', id: 'MealDiv', classList: ['WeekMeal'], children: i === 5 ? [makeCheckedOption('خوراک کوردن بلو')] : [] })
      )
    ]
  });
  const desktopDinnerRow = makeElement({
    tagName: 'div',
    children: [
      makeElement({ tagName: 'div', classList: ['reserveFoodMeal'], children: [makeElement({ tagName: 'span', classList: ['TimeMeal'], textContent: 'شام' })] }),
      ...Array.from({ length: 7 }, (_, i) =>
        makeElement({
          tagName: 'div',
          id: 'MealDiv',
          classList: ['WeekMeal'],
          children: i === 0 ? [makeCheckedOption('خوراک سالاد الویه')] : i === 2 ? [makeCheckedOption('سبزی پلو با تن ماهی')] : []
        })
      )
    ]
  });

  // Mobile duplicate layout: all 1-col .WeekMeal items inside a shared mobile wrapper with .dayContainer
  const mobileNodes = [];
  for (let i = 0; i < 7; i++) {
    mobileNodes.push(makeElement({ tagName: 'div', classList: ['dayContainer'], textContent: dates[i] }));
    mobileNodes.push(makeElement({ tagName: 'span', classList: ['TimeMeal'], textContent: 'ناهار' }));
    mobileNodes.push(
      makeElement({ tagName: 'div', id: 'MealDiv', classList: ['WeekMeal'], children: i === 5 ? [makeCheckedOption('خوراک کوردن بلو')] : [] })
    );
    mobileNodes.push(makeElement({ tagName: 'span', classList: ['TimeMeal'], textContent: 'شام' }));
    mobileNodes.push(
      makeElement({
        tagName: 'div',
        id: 'MealDiv',
        classList: ['WeekMeal'],
        children: i === 0 ? [makeCheckedOption('خوراک سالاد الویه')] : i === 2 ? [makeCheckedOption('سبزی پلو با تن ماهی')] : []
      })
    );
  }
  const mobileWrapper = makeElement({ tagName: 'div', children: mobileNodes });

  const doc = makeElement({
    tagName: 'div',
    children: [summaryTable, ...headerCols, desktopLunchRow, desktopDinnerRow, mobileWrapper]
  });

  const result = Parser.parseReserveDocument(doc, {
    groupId: '133',
    groupName: 'خوابگاه کوی دانشگاه',
    restId: '16',
    restName: 'خوابگاه کوی-برادران'
  });

  assert.equal(result.reservations.length, 3);
  const byKey = new Map(result.reservations.map((r) => [`${r.mealKey}:${r.dayIndex}`, r]));
  assert.deepEqual(byKey.get('lunch:5').foods.map((f) => f.name), ['خوراک کوردن بلو']);
  assert.deepEqual(byKey.get('dinner:0').foods.map((f) => f.name), ['خوراک سالاد الویه']);
  assert.deepEqual(byKey.get('dinner:2').foods.map((f) => f.name), ['سبزی پلو با تن ماهی']);
  assert.equal(byKey.has('lunch:1'), false);
  assert.equal(byKey.has('lunch:3'), false);
});

test('getDisplayStatus maps received->green, past/expired sent->missed, upcoming sent->sent, pending->pending', () => {
  const nowInfo = { todayJalali: '1405/09/11', hour: 20 };

  assert.deepEqual(
    Parser.getDisplayStatus({ statusType: 'received', statusText: 'دریافت شده', date: '1405/09/08', mealKey: 'lunch' }, nowInfo),
    { type: 'received', label: 'دریافت شده' }
  );
  assert.deepEqual(
    Parser.getDisplayStatus({ statusType: 'sent', statusText: 'فرستاده شده', date: '1405/09/07', mealKey: 'lunch' }, nowInfo),
    { type: 'missed', label: 'دریافت نشده' }
  );
  assert.deepEqual(
    Parser.getDisplayStatus({ statusType: 'sent', statusText: 'فرستاده شده', date: '1405/09/11', mealKey: 'lunch' }, nowInfo),
    { type: 'missed', label: 'دریافت نشده' }
  );
  assert.deepEqual(
    Parser.getDisplayStatus({ statusType: 'sent', statusText: 'فرستاده شده', date: '1405/09/11', mealKey: 'dinner' }, nowInfo),
    { type: 'sent', label: 'در انتظار تحویل' }
  );
  assert.deepEqual(
    Parser.getDisplayStatus({ statusType: 'sent', statusText: 'فرستاده شده', date: '1405/09/14', mealKey: 'lunch' }, nowInfo),
    { type: 'sent', label: 'در انتظار تحویل' }
  );
  assert.deepEqual(
    Parser.getDisplayStatus({ statusType: 'pending', statusText: 'فرستاده نشده', date: '1405/09/12', mealKey: 'lunch' }, nowInfo),
    { type: 'pending', label: 'فرستاده نشده' }
  );
});

test('manifest.json is valid MV3 and references existing files', () => {
  const root = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(fs.existsSync(path.join(root, manifest.action.default_popup)));
  for (const cs of manifest.content_scripts) {
    for (const f of [...cs.css, ...cs.js]) {
      assert.ok(fs.existsSync(path.join(root, f)), `Missing file: ${f}`);
    }
  }
  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(root, iconPath)), `Missing icon: ${iconPath}`);
  }
  for (const war of manifest.web_accessible_resources || []) {
    for (const resPath of war.resources || []) {
      assert.ok(fs.existsSync(path.join(root, resPath)), `Missing resource: ${resPath}`);
    }
  }
});

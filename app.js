// Прокат · панель бронирований. Вся логика локальная, без внешних зависимостей.
// Чистые функции (parseCsv, validateBookings, applyFilters, computeKpis, byDay, byInventory)
// отделены от UI и используются также скриптом проверки out/verify_app.js.

// ===== Справочники =====

var REQUIRED_COLUMNS = ['id','date','rental_point','activity','channel','status','quantity','amount','refund_amount','comment'];

var POINT_LABELS = { ice_center: 'Ледовый центр', forest_base: 'Лесная база', north_slope: 'Северный склон' };
var ACTIVITY_LABELS = { ski: 'Лыжи', skate: 'Коньки', snowboard: 'Сноуборды', tube: 'Тюбинги' };
var CHANNEL_LABELS = { site: 'Сайт', desk: 'Стойка', phone: 'Телефон' };
var STATUS_LABELS = {
  paid: 'Оплачено',
  partially_refunded: 'Частичный возврат',
  refunded: 'Полный возврат',
  cancelled: 'Отменено',
  pending: 'Ожидает оплаты'
};

var POINT_ORDER = ['ice_center', 'forest_base', 'north_slope'];
var ACTIVITY_ORDER = ['ski', 'skate', 'snowboard', 'tube'];
var STATUS_ORDER = ['paid', 'partially_refunded', 'refunded', 'cancelled', 'pending'];

var fmtInt = new Intl.NumberFormat('ru-RU');
function money(n) { return fmtInt.format(n) + ' ₽'; }
function num(n) { return fmtInt.format(n); }
function dateRu(iso) { var p = iso.split('-'); return p[2] + '.' + p[1] + '.' + p[0]; }
function dateShort(iso) { var p = iso.split('-'); return p[2] + '.' + p[1]; }
function plural(n, one, few, many) {
  var m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

// ===== Парсер CSV (RFC 4180: кавычки, запятые и переносы внутри кавычек) =====

function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  var rows = [], row = [], field = '', inQuotes = false, i = 0, n = text.length;

  function endField() { row.push(field); field = ''; }
  function endRow() {
    endField();
    if (row.length === 1 && row[0].trim() === '') { row = []; return; } // пустая строка
    rows.push(row); row = [];
  }

  while (i < n) {
    var c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { inQuotes = true; i++; continue; }
    if (c === ',') { endField(); i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { endRow(); i++; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

// ===== Валидация =====

function toInt(s) { return /^-?\d+$/.test(s) ? parseInt(s, 10) : null; }

function isRealDate(s) {
  var p = s.split('-').map(Number);
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2];
}

function validateHeader(header) {
  var missing = REQUIRED_COLUMNS.filter(function (c) { return header.indexOf(c) === -1; });
  if (missing.length) return 'Отсутствуют столбцы: ' + missing.join(', ');
  if (new Set(header).size !== header.length) return 'В заголовке есть повторяющиеся столбцы';
  return null;
}

// Возвращает { rows, errors }; при errors.length > 0 файл целиком отклоняется.
function validateBookings(header, dataRows) {
  var errors = [], rows = [], seen = new Map();
  var col = {};
  header.forEach(function (h, idx) { col[h] = idx; });

  dataRows.forEach(function (r, idx) {
    var lineNo = idx + 2; // условный номер строки данных (заголовок — строка 1)
    if (r.length !== header.length) {
      errors.push('Строка ' + lineNo + ': столбцов ' + r.length + ' вместо ' + header.length);
      return;
    }
    function get(name) { return (r[col[name]] || '').trim(); }
    var id = get('id');
    var ref = id ? 'Бронь ' + id : 'Строка ' + lineNo;

    if (!id) errors.push(ref + ': пустой номер брони (id)');

    var date = get('date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isRealDate(date)) {
      errors.push(ref + ': некорректная дата «' + date + '» (ожидается ГГГГ-ММ-ДД)');
    }

    var point = get('rental_point');
    if (!(point in POINT_LABELS)) errors.push(ref + ': неизвестная точка выдачи «' + point + '»');
    var act = get('activity');
    if (!(act in ACTIVITY_LABELS)) errors.push(ref + ': неизвестный инвентарь «' + act + '»');
    var ch = get('channel');
    if (!(ch in CHANNEL_LABELS)) errors.push(ref + ': неизвестный канал «' + ch + '»');
    var st = get('status');
    if (!(st in STATUS_LABELS)) errors.push(ref + ': неизвестный статус «' + st + '»');

    var q = toInt(get('quantity')), a = toInt(get('amount')), rf = toInt(get('refund_amount'));
    if (q === null) errors.push(ref + ': количество «' + get('quantity') + '» не является целым числом');
    if (a === null) errors.push(ref + ': оплата «' + get('amount') + '» не является целым числом');
    if (rf === null) errors.push(ref + ': возврат «' + get('refund_amount') + '» не является целым числом');
    if (q !== null && q <= 0) errors.push(ref + ': количество должно быть больше нуля');
    if (a !== null && a < 0) errors.push(ref + ': оплата не может быть отрицательной');
    if (rf !== null && rf < 0) errors.push(ref + ': возврат не может быть отрицательным');
    if (a !== null && rf !== null && rf > a) {
      errors.push(ref + ': возврат (' + num(rf) + ' ₽) больше оплаты (' + num(a) + ' ₽)');
    }

    // Согласованность статуса и денег (требование ТЗ)
    if (a !== null && rf !== null && (st in STATUS_LABELS)) {
      if (st === 'paid' && !(a > 0 && rf === 0)) {
        errors.push(ref + ': статус «Оплачено», но оплата ' + num(a) + ' ₽ / возврат ' + num(rf) + ' ₽');
      }
      if (st === 'partially_refunded' && !(a > 0 && rf > 0 && rf < a)) {
        errors.push(ref + ': статус «Частичный возврат», но оплата ' + num(a) + ' ₽ / возврат ' + num(rf) + ' ₽ (ожидался возврат строго между 0 и оплатой)');
      }
      if (st === 'refunded' && !(a > 0 && rf === a)) {
        errors.push(ref + ': статус «Полный возврат», но оплата ' + num(a) + ' ₽ / возврат ' + num(rf) + ' ₽');
      }
      if ((st === 'cancelled' || st === 'pending') && !(a === 0 && rf === 0)) {
        errors.push(ref + ': статус «' + STATUS_LABELS[st] + '», но оплата ' + num(a) + ' ₽ / возврат ' + num(rf) + ' ₽ (ожидались нули)');
      }
    }

    if (id) {
      if (seen.has(id)) {
        errors.push('Номер брони ' + id + ' повторяется (строки ' + seen.get(id) + ' и ' + lineNo + ')');
      } else {
        seen.set(id, lineNo);
      }
    }

    rows.push({
      id: id, date: date, rental_point: point, activity: act, channel: ch, status: st,
      quantity: q === null ? 0 : q, amount: a === null ? 0 : a, refund_amount: rf === null ? 0 : rf,
      comment: get('comment')
    });
  });

  return { rows: rows, errors: errors };
}

function buildModel(rows, fileName) {
  var dates = rows.map(function (r) { return r.date; })
    .filter(function (v, i, arr) { return arr.indexOf(v) === i; })
    .sort();
  function present(order, field) {
    return order.filter(function (v) {
      return rows.some(function (r) { return r[field] === v; });
    });
  }
  return {
    fileName: fileName,
    rows: rows,
    dates: dates,
    minDate: dates[0],
    maxDate: dates[dates.length - 1],
    points: present(POINT_ORDER, 'rental_point'),
    activities: present(ACTIVITY_ORDER, 'activity'),
    statuses: present(STATUS_ORDER, 'status')
  };
}

// ===== Фильтры и агрегаты =====

function emptyFilters() {
  return { dateFrom: '', dateTo: '', points: new Set(), activities: new Set(), statuses: new Set() };
}

function applyFilters(model, f) {
  var from = f.dateFrom || model.minDate;
  var to = f.dateTo || model.maxDate;
  return model.rows.filter(function (r) {
    if (r.date < from || r.date > to) return false;
    if (f.points.size && !f.points.has(r.rental_point)) return false;
    if (f.activities.size && !f.activities.has(r.activity)) return false;
    if (f.statuses.size && !f.statuses.has(r.status)) return false;
    return true;
  });
}

// Четыре показателя из ТЗ — всегда по одному и тому же набору строк.
function computeKpis(rows) {
  var total = rows.length, paidCount = 0, gross = 0, refunds = 0;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    gross += r.amount;
    refunds += r.refund_amount;
    if (r.amount - r.refund_amount > 0) paidCount++;
  }
  return { total: total, paidCount: paidCount, gross: gross, refunds: refunds, net: gross - refunds };
}

function byDay(rows) {
  var m = new Map();
  rows.forEach(function (r) {
    var d = m.get(r.date);
    if (!d) { d = { date: r.date, total: 0, paidCount: 0, gross: 0, refunds: 0, net: 0 }; m.set(r.date, d); }
    d.total++;
    d.gross += r.amount;
    d.refunds += r.refund_amount;
    d.net += r.amount - r.refund_amount;
    if (r.amount - r.refund_amount > 0) d.paidCount++;
  });
  return Array.from(m.values()).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}

function byInventory(rows) {
  var m = new Map();
  rows.forEach(function (r) {
    var d = m.get(r.activity);
    if (!d) { d = { activity: r.activity, paidCount: 0, net: 0 }; m.set(r.activity, d); }
    d.net += r.amount - r.refund_amount;
    if (r.amount - r.refund_amount > 0) d.paidCount++;
  });
  return Array.from(m.values()).sort(function (a, b) { return b.net - a.net || a.activity.localeCompare(b.activity); });
}

// ===== Экспорт CSV (четыре файла по текущему отбору) =====

function csvCell(value) {
  var s = String(value);
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function csvLine(cells) { return cells.map(csvCell).join(','); }

function cmpCode(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }

// «Брони» и «Возвраты»: исходные столбцы и их порядок, только строки отбора.
function bookingsCsvText(rows) {
  var lines = [csvLine(REQUIRED_COLUMNS)];
  rows.forEach(function (r) {
    lines.push(csvLine([r.id, r.date, r.rental_point, r.activity, r.channel, r.status,
      r.quantity, r.amount, r.refund_amount, r.comment]));
  });
  return lines.join('\r\n') + '\r\n';
}

// «Выручка по дням»: одна строка на дату проката, даты по возрастанию.
function revenueByDayCsvText(days) {
  var lines = [csvLine(['date', 'bookings_total', 'paid_bookings', 'gross_amount', 'refund_amount', 'net_amount'])];
  days.forEach(function (d) {
    lines.push(csvLine([d.date, d.total, d.paidCount, d.gross, d.refunds, d.net]));
  });
  return lines.join('\r\n') + '\r\n';
}

function byPointActivity(rows) {
  var m = new Map();
  rows.forEach(function (r) {
    var key = r.rental_point + '|' + r.activity;
    var d = m.get(key);
    if (!d) {
      d = { rental_point: r.rental_point, activity: r.activity, total: 0, paidCount: 0, gross: 0, refunds: 0, net: 0 };
      m.set(key, d);
    }
    d.total++;
    d.gross += r.amount;
    d.refunds += r.refund_amount;
    d.net += r.amount - r.refund_amount;
    if (r.amount - r.refund_amount > 0) d.paidCount++;
  });
  return Array.from(m.values()).sort(function (a, b) {
    return cmpCode(a.rental_point, b.rental_point) || cmpCode(a.activity, b.activity);
  });
}

// «Точки и инвентарь»: одна строка на пару, сортировка по кодам.
function pointActivityCsvText(groups) {
  var lines = [csvLine(['rental_point', 'activity', 'bookings_total', 'paid_bookings', 'gross_amount', 'refund_amount', 'net_amount'])];
  groups.forEach(function (d) {
    lines.push(csvLine([d.rental_point, d.activity, d.total, d.paidCount, d.gross, d.refunds, d.net]));
  });
  return lines.join('\r\n') + '\r\n';
}

// Тот же набор записей, который питает экран (обновляется в renderAll).
function currentSelection() {
  if (!state.model) return [];
  if (state.selection) return state.selection;
  return applyFilters(state.model, state.filters);
}

// Текст CSV по виду файла; null — если файл не загружен.
function buildExportCsv(kind) {
  if (!state.model) return null;
  var list = currentSelection();
  if (kind === 'bookings') return bookingsCsvText(list);
  if (kind === 'day') return revenueByDayCsvText(byDay(list));
  if (kind === 'point-activity') return pointActivityCsvText(byPointActivity(list));
  if (kind === 'refunds') return bookingsCsvText(list.filter(function (r) { return r.refund_amount > 0; }));
  return null;
}

function triggerDownload(kind, fileName) {
  var text = buildExportCsv(kind);
  if (text === null) return;
  // BOM нужен, чтобы Excel корректно открывал кириллицу; сам файл — обычный UTF-8.
  var blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

// ===== Состояние приложения =====

var state = { model: null, filters: emptyFilters(), page: 1, pageSize: 20, errors: null, selection: null };

function loadCsvText(text, fileName) {
  function fail(errs) {
    state.errors = errs;
    state.model = null;
    state.filters = emptyFilters();
    state.page = 1;
    renderAll();
  }

  var parsed = parseCsv(text);
  if (parsed.length === 0) { fail(['Файл пуст — нет ни заголовка, ни строк данных']); return; }

  var header = parsed[0];
  var headerErr = validateHeader(header);
  if (headerErr) { fail([headerErr]); return; }

  var res = validateBookings(header, parsed.slice(1));
  if (res.errors.length) { fail(res.errors); return; }
  if (res.rows.length === 0) { fail(['В файле нет строк данных (только заголовок)']); return; }

  state.model = buildModel(res.rows, fileName);
  state.errors = null;
  state.filters = emptyFilters();
  state.page = 1;

  var dateFrom = document.getElementById('dateFrom');
  var dateTo = document.getElementById('dateTo');
  dateFrom.min = state.model.minDate; dateFrom.max = state.model.maxDate;
  dateTo.min = state.model.minDate; dateTo.max = state.model.maxDate;
  dateFrom.value = ''; dateTo.value = '';

  buildChips();
  renderAll();
  applyQaPreset();
}

// ===== UI =====

function $(id) { return document.getElementById(id); }

function buildChipGroup(containerId, values, labels, key) {
  var box = $(containerId);
  box.innerHTML = '';
  values.forEach(function (v) {
    var label = document.createElement('label');
    label.className = 'chip';
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.value = v;
    input.addEventListener('change', function () {
      label.classList.toggle('chip-on', input.checked);
      var set = new Set();
      box.querySelectorAll('input:checked').forEach(function (i) { set.add(i.value); });
      state.filters[key] = set;
      state.page = 1;
      renderAll();
    });
    label.appendChild(input);
    label.appendChild(document.createTextNode(labels[v] || v));
    box.appendChild(label);
  });
}

function buildChips() {
  buildChipGroup('pointChips', state.model.points, POINT_LABELS, 'points');
  buildChipGroup('activityChips', state.model.activities, ACTIVITY_LABELS, 'activities');
  buildChipGroup('statusChips', state.model.statuses, STATUS_LABELS, 'statuses');
}

function resetFilters() {
  state.filters = emptyFilters();
  state.page = 1;
  $('dateFrom').value = '';
  $('dateTo').value = '';
  document.querySelectorAll('.chips input').forEach(function (i) {
    i.checked = false;
    i.closest('.chip').classList.remove('chip-on');
  });
  renderAll();
}

function renderStatus() {
  var box = $('uploadStatus');
  if (state.errors) {
    box.className = 'upload-status is-error';
    var shown = state.errors.slice(0, 6);
    var more = state.errors.length - shown.length;
    box.innerHTML =
      '<strong>Не удалось загрузить файл. Причина:</strong>' +
      '<ul>' + shown.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') +
      (more > 0 ? '<li>…и ещё ' + num(more) + ' ' + plural(more, 'проблема', 'проблемы', 'проблем') + '</li>' : '') +
      '</ul>' +
      '<span>Прежние показатели сброшены, скачивание недоступно. Загрузите корректный CSV, чтобы продолжить.</span>';
  } else if (state.model) {
    var m = state.model;
    var n = m.rows.length;
    box.className = 'upload-status is-ok';
    box.innerHTML = 'Файл: <strong>' + esc(m.fileName) + '</strong> · ' +
      num(n) + ' ' + plural(n, 'бронь', 'брони', 'броней') +
      ' · период <strong>' + dateRu(m.minDate) + ' – ' + dateRu(m.maxDate) + '</strong> (обе даты включены)';
  } else {
    box.className = 'upload-status is-idle';
    box.textContent = 'Файл не выбран. Выберите CSV-выгрузку с диска — импорт и все расчёты выполняются локально в браузере.';
  }
}

function renderFilterControls(list) {
  var has = !!state.model;
  $('filtersCard').classList.toggle('is-disabled', !has);
  ['dateFrom', 'dateTo', 'resetFilters'].forEach(function (id) { $(id).disabled = !has; });
  ['dlBookings', 'dlDay', 'dlPointActivity', 'dlRefunds'].forEach(function (id) { $(id).disabled = !has; });
  document.querySelectorAll('.chips input').forEach(function (i) { i.disabled = !has; });
  var count = $('selectionCount');
  if (has) {
    count.textContent = 'Отобрано ' + num(list.length) + ' ' +
      plural(list.length, 'бронь', 'брони', 'броней') + ' из ' + num(state.model.rows.length);
  } else {
    count.textContent = '—';
  }
}

function renderKpis(list) {
  if (!state.model) {
    ['kpiTotal', 'kpiPaid', 'kpiNet', 'kpiRefunds'].forEach(function (id) { $(id).textContent = '—'; });
    return;
  }
  var k = computeKpis(list);
  $('kpiTotal').textContent = num(k.total);
  $('kpiPaid').textContent = num(k.paidCount);
  $('kpiNet').textContent = money(k.net);
  $('kpiRefunds').textContent = money(k.refunds);
}

function emptyBox(msg) { return '<div class="empty-box">' + msg + '</div>'; }

function renderChart(days) {
  var wrap = $('chartWrap');
  if (!state.model) {
    wrap.innerHTML = emptyBox('Загрузите CSV-файл — здесь появится график чистой выручки по дням.');
    return;
  }
  if (!days.length) {
    wrap.innerHTML = emptyBox('По выбранным фильтрам броней нет — постройте график, изменив условия.');
    return;
  }
  var barW = 48, gap = 12, padLeft = 52, padRight = 14, padTop = 58, padBottom = 34;
  var plotH = 210;
  var height = padTop + plotH + padBottom;
  var width = padLeft + padRight + days.length * barW + (days.length - 1) * gap;
  var baseY = padTop + plotH;
  var maxNet = Math.max.apply(null, days.map(function (d) { return d.net; }));
  var top = maxNet > 0 ? maxNet : 1;
  function y(v) { return padTop + plotH * (1 - v / top); }

  var s = '<svg viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height +
    '" role="img" aria-label="Чистая выручка по дням">';
  [[0, '0'], [top / 2, num(Math.round(top / 2))], [top, num(top)]].forEach(function (g) {
    var gy = Math.round(y(g[0])) + 0.5;
    s += '<line x1="' + padLeft + '" x2="' + (width - padRight) + '" y1="' + gy + '" y2="' + gy +
      '" stroke="#e5e8ee" stroke-width="1"/>';
    s += '<text x="' + (padLeft - 8) + '" y="' + (gy + 3) + '" text-anchor="end" font-size="10" fill="#98a1b0">' + g[1] + '</text>';
  });

  days.forEach(function (d, i) {
    var bx = padLeft + i * (barW + gap);
    var cx = bx + barW / 2;
    var h = d.net > 0 ? Math.max(2, plotH * d.net / top) : 2;
    var barTop = baseY - h;
    var dow = new Date(d.date + 'T00:00:00Z').getUTCDay();
    var weekend = dow === 0 || dow === 6;
    var tip = dateRu(d.date) + ' · броней: ' + d.total + ' · с оплатой: ' + d.paidCount +
      ' · чистая выручка: ' + money(d.net);
    s += '<rect x="' + bx + '" y="' + barTop + '" width="' + barW + '" height="' + h +
      '" rx="3" fill="' + (d.net > 0 ? '#4c6ef5' : '#d6dce6') + '" opacity="' + (d.net > 0 ? '0.92' : '1') + '">' +
      '<title>' + esc(tip) + '</title></rect>';
    // точная сумма над столбцом (вертикально, чтобы уместились любые значения)
    s += '<text x="' + (cx + 4) + '" y="' + (barTop - 6) + '" transform="rotate(-90 ' + (cx + 4) + ' ' + (barTop - 6) +
      ')" text-anchor="start" font-size="10" font-weight="600" fill="#3d4654">' + num(d.net) + '</text>';
    // дата под столбцом
    s += '<text x="' + cx + '" y="' + (baseY + 16) + '" text-anchor="middle" font-size="10" fill="' +
      (weekend ? '#3c4350' : '#98a1b0') + '"' + (weekend ? ' font-weight="700"' : '') + '>' + dateShort(d.date) + '</text>';
  });
  s += '</svg>';
  wrap.innerHTML = s;
}

function renderInventory(list) {
  var wrap = $('invWrap');
  if (!state.model) {
    wrap.innerHTML = emptyBox('Загрузите CSV-файл — здесь появится сравнение инвентаря.');
    return;
  }
  if (!list.length) {
    wrap.innerHTML = emptyBox('По выбранным фильтрам броней нет.');
    return;
  }
  var rows = byInventory(list);
  var maxNet = Math.max.apply(null, rows.map(function (r) { return r.net; }).concat([1]));
  var t = state.model ? computeKpis(list) : null;
  var html = '<table class="inv-table"><thead><tr>' +
    '<th>Инвентарь</th><th class="num">Брони с оплатой</th><th class="num">Чистая выручка</th><th style="width:32%"></th>' +
    '</tr></thead><tbody>';
  rows.forEach(function (r) {
    var w = Math.round(r.net / maxNet * 100);
    html += '<tr><td class="inv-name">' + (ACTIVITY_LABELS[r.activity] || r.activity) + '</td>' +
      '<td class="num">' + num(r.paidCount) + '</td>' +
      '<td class="num">' + money(r.net) + '</td>' +
      '<td><div class="hbar"><i style="width:' + w + '%"></i></div></td></tr>';
  });
  html += '</tbody><tfoot><tr>' +
    '<td class="inv-name">Всего</td>' +
    '<td class="num">' + num(t.paidCount) + '</td>' +
    '<td class="num">' + money(t.net) + '</td><td></td></tr></tfoot></table>';
  wrap.innerHTML = html;
}

function renderTable(list) {
  var table = $('bookTable');
  var msg = $('tableMsg');
  var prev = $('prevPage'), next = $('nextPage'), info = $('pageInfo');
  if (!state.model) {
    table.classList.add('hidden');
    msg.classList.remove('hidden');
    msg.textContent = 'Загрузите CSV-файл — здесь появится список броней.';
    info.textContent = '—';
    prev.disabled = next.disabled = true;
    return;
  }
  if (!list.length) {
    table.classList.add('hidden');
    msg.classList.remove('hidden');
    msg.textContent = 'По выбранным фильтрам броней нет — измените условия.';
    info.textContent = '—';
    prev.disabled = next.disabled = true;
    return;
  }
  var totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
  state.page = Math.min(Math.max(1, state.page), totalPages);
  var start = (state.page - 1) * state.pageSize;
  var pageRows = list.slice(start, start + state.pageSize);

  var html = '';
  pageRows.forEach(function (r, i) {
    var net = r.amount - r.refund_amount;
    html += '<tr>' +
      '<td class="num">' + (start + i + 1) + '</td>' +
      '<td class="cell-id">' + esc(r.id) + '</td>' +
      '<td>' + dateRu(r.date) + '</td>' +
      '<td>' + (POINT_LABELS[r.rental_point] || r.rental_point) + '</td>' +
      '<td>' + (ACTIVITY_LABELS[r.activity] || r.activity) + '</td>' +
      '<td>' + (CHANNEL_LABELS[r.channel] || r.channel) + '</td>' +
      '<td><span class="badge b-' + esc(r.status) + '">' + (STATUS_LABELS[r.status] || r.status) + '</span></td>' +
      '<td class="num">' + num(r.quantity) + '</td>' +
      '<td class="num">' + money(r.amount) + '</td>' +
      '<td class="num">' + (r.refund_amount > 0 ? money(r.refund_amount) : '—') + '</td>' +
      '<td class="num">' + money(net) + '</td>' +
      '<td class="cell-comment">' + (r.comment ? esc(r.comment) : '—') + '</td>' +
      '</tr>';
  });
  $('tableBody').innerHTML = html;
  table.classList.remove('hidden');
  msg.classList.add('hidden');
  info.textContent = 'Стр. ' + state.page + ' из ' + totalPages + ' · ' +
    num(list.length) + ' ' + plural(list.length, 'строка', 'строки', 'строк');
  prev.disabled = state.page <= 1;
  next.disabled = state.page >= totalPages;
}

function renderNotice(list) {
  var notice = $('notice');
  if (state.model && list.length === 0) {
    notice.textContent = 'По фильтрам ничего не найдено — показатели показывают нули. Измените период, точку, инвентарь или статус.';
    notice.classList.remove('hidden');
  } else {
    notice.classList.add('hidden');
  }
}

function renderAll() {
  var list = state.model ? applyFilters(state.model, state.filters) : [];
  state.selection = list;
  renderStatus();
  renderFilterControls(list);
  renderNotice(list);
  renderKpis(list);
  renderChart(byDay(list));
  renderInventory(list);
  renderTable(list);
}

// ===== Загрузка файла =====

function readFile(file) {
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () { loadCsvText(String(reader.result), file.name); };
  reader.onerror = function () {
    state.errors = ['Не удалось прочитать файл с диска'];
    state.model = null;
    state.filters = emptyFilters();
    renderAll();
  };
  reader.readAsText(file, 'utf-8');
}

// Демо-режим для автоматической проверки: index.html?demo=1 подхватывает data/bookings.csv,
// &f=example применяет фильтры «Лесная база · Лыжи · 21.11.2026», &f=empty — заведомо пустой отбор.
function applyQaPreset() {
  var q;
  try { q = new URLSearchParams(window.location.search).get('f'); } catch (e) { return; }
  if (!q || !state.model) return;
  function setDates(a, b) { $('dateFrom').value = a; $('dateTo').value = b; state.filters.dateFrom = a; state.filters.dateTo = b; }
  function setChips(containerId, key, values) {
    var box = $(containerId);
    box.querySelectorAll('input').forEach(function (i) {
      var on = values.indexOf(i.value) !== -1;
      i.checked = on;
      i.closest('.chip').classList.toggle('chip-on', on);
    });
    state.filters[key] = new Set(values);
  }
  if (q === 'example') {
    setDates('2026-11-21', '2026-11-21');
    setChips('pointChips', 'points', ['forest_base']);
    setChips('activityChips', 'activities', ['ski']);
  } else if (q === 'empty') {
    setDates('2026-11-12', '2026-11-12');
    setChips('pointChips', 'points', ['north_slope']);
    setChips('activityChips', 'activities', ['tube']);
  }
  state.page = 1;
  renderAll();
}

function init() {
  $('fileInput').addEventListener('change', function (e) {
    readFile(e.target.files && e.target.files[0]);
    e.target.value = ''; // позволяет выбрать тот же файл повторно
  });

  var card = $('uploadCard');
  ['dragover', 'dragenter'].forEach(function (ev) {
    card.addEventListener(ev, function (e) { e.preventDefault(); card.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    card.addEventListener(ev, function (e) { e.preventDefault(); card.classList.remove('dragover'); });
  });
  card.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) readFile(f);
  });

  $('dateFrom').addEventListener('change', function (e) {
    state.filters.dateFrom = e.target.value; state.page = 1; renderAll();
  });
  $('dateTo').addEventListener('change', function (e) {
    state.filters.dateTo = e.target.value; state.page = 1; renderAll();
  });
  $('resetFilters').addEventListener('click', resetFilters);
  $('prevPage').addEventListener('click', function () { state.page--; renderAll(); });
  $('nextPage').addEventListener('click', function () { state.page++; renderAll(); });

  $('dlBookings').addEventListener('click', function () { triggerDownload('bookings', 'bookings-selection.csv'); });
  $('dlDay').addEventListener('click', function () { triggerDownload('day', 'revenue-by-day.csv'); });
  $('dlPointActivity').addEventListener('click', function () { triggerDownload('point-activity', 'revenue-by-point-and-activity.csv'); });
  $('dlRefunds').addEventListener('click', function () { triggerDownload('refunds', 'refunds.csv'); });

  // Диагностический доступ для проверки (не влияет на обычное использование)
  window.loadCsvText = loadCsvText;
  window.__buildExport = buildExportCsv; // диагностика: текст CSV без запуска скачивания
  window.__dashState = function () { return state; };

  renderAll();

  if (new URLSearchParams(window.location.search).get('demo') === '1') {
    fetch('data/bookings.csv')
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.text(); })
      .then(function (t) { loadCsvText(t, 'bookings.csv'); })
      .catch(function () { /* при открытии с диска fetch недоступен — выберите файл вручную */ });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}

// Экспорт чистых функций для скрипта проверки (out/verify_app.js).
// В браузере module не существует — блок пропускается.
if (typeof module !== 'undefined' && module.exports !== undefined) {
  module.exports = {
    REQUIRED_COLUMNS: REQUIRED_COLUMNS,
    POINT_LABELS: POINT_LABELS,
    ACTIVITY_LABELS: ACTIVITY_LABELS,
    CHANNEL_LABELS: CHANNEL_LABELS,
    STATUS_LABELS: STATUS_LABELS,
    parseCsv: parseCsv,
    validateHeader: validateHeader,
    validateBookings: validateBookings,
    buildModel: buildModel,
    emptyFilters: emptyFilters,
    applyFilters: applyFilters,
    computeKpis: computeKpis,
    byDay: byDay,
    byInventory: byInventory,
    csvCell: csvCell,
    cmpCode: cmpCode,
    bookingsCsvText: bookingsCsvText,
    revenueByDayCsvText: revenueByDayCsvText,
    byPointActivity: byPointActivity,
    pointActivityCsvText: pointActivityCsvText
  };
}

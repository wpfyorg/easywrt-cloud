(function () {
  var NS = 'http://www.w3.org/2000/svg';
  var INK = '#5f6664';
  var GRID = '#e4e8e6';

  function el(name, attrs) {
    var node = document.createElementNS(NS, name);
    for (var key in attrs) node.setAttribute(key, attrs[key]);
    return node;
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function fmtNum(v) {
    if (Math.abs(v) >= 100) return v.toFixed(0);
    if (Math.abs(v) >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }

  function timeLabel(ts, span) {
    var date = new Date(ts * 1000);
    if (span > 86400) return date.getUTCDate() + '/' + (date.getUTCMonth() + 1);
    return pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes());
  }

  function addLegend(fig, series) {
    if (series.length < 2) return;
    var legend = document.createElement('div');
    legend.className = 'legend';
    series.forEach(function (item, index) {
      var span = document.createElement('span');
      span.className = 'legend-item';
      var swatch = document.createElement('span');
      swatch.className = 'swatch s' + (index % 3);
      span.appendChild(swatch);
      span.appendChild(document.createTextNode(item.name));
      legend.appendChild(span);
    });
    fig.appendChild(legend);
  }

  function paths(values, x, y) {
    var d = '';
    var open = false;
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) { open = false; continue; }
      var px = x(i).toFixed(1);
      var py = y(v).toFixed(1);
      if (!open) {
        d += 'M' + px + ' ' + py;
        var before = i > 0 && typeof values[i - 1] === 'number' && Number.isFinite(values[i - 1]);
        var after = i + 1 < values.length && typeof values[i + 1] === 'number' && Number.isFinite(values[i + 1]);
        if (!before && !after) d += 'L' + px + ' ' + py;
      } else {
        d += 'L' + px + ' ' + py;
      }
      open = true;
    }
    return d;
  }

  function drawLine(fig, cfg) {
    var W = 640, H = 190, L = 46, R = 10, T = 14, B = 26;
    addLegend(fig, cfg.series);
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': cfg.title });
    var all = [];
    cfg.series.forEach(function (s) {
      s.values.forEach(function (v) { if (typeof v === 'number' && Number.isFinite(v)) all.push(v); });
    });
    if (!all.length) {
      var empty = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: INK, 'font-size': 12 });
      empty.textContent = 'No data yet.';
      svg.appendChild(empty);
      fig.appendChild(svg);
      return;
    }
    var min = Math.min.apply(null, all);
    var max = Math.max.apply(null, all);
    if (min > 0) min = 0;
    if (min === max) max = min + 1;
    var n = cfg.labels.length;
    function x(i) { return L + (n <= 1 ? 0.5 : i / (n - 1)) * (W - L - R); }
    function y(v) { return T + (1 - (v - min) / (max - min)) * (H - T - B); }

    for (var tick = 0; tick <= 2; tick++) {
      var value = min + (max - min) * (tick / 2);
      var gy = y(value);
      svg.appendChild(el('line', { x1: L, x2: W - R, y1: gy, y2: gy, stroke: GRID, 'stroke-width': 1 }));
      var label = el('text', { x: L - 6, y: gy + 4, 'text-anchor': 'end', fill: INK, 'font-size': 11 });
      label.textContent = fmtNum(value);
      svg.appendChild(label);
    }

    var span = n > 1 ? cfg.labels[n - 1] - cfg.labels[0] : 0;
    var first = el('text', { x: L, y: H - 8, fill: INK, 'font-size': 11 });
    first.textContent = timeLabel(cfg.labels[0], span);
    svg.appendChild(first);
    var last = el('text', { x: W - R, y: H - 8, 'text-anchor': 'end', fill: INK, 'font-size': 11 });
    last.textContent = timeLabel(cfg.labels[n - 1], span) + ' UTC';
    svg.appendChild(last);

    var unit = el('text', { x: W - R, y: T - 2, 'text-anchor': 'end', fill: INK, 'font-size': 11 });
    unit.textContent = cfg.unit;
    svg.appendChild(unit);

    cfg.series.forEach(function (s) {
      var d = paths(s.values, x, y);
      if (!d) return;
      svg.appendChild(el('path', {
        d: d, fill: 'none', stroke: s.color, 'stroke-width': 1.6,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    });
    fig.appendChild(svg);
  }

  function drawSpark(fig, cfg) {
    var W = 130, H = 30, P = 4;
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': cfg.title });
    var values = cfg.series[0] ? cfg.series[0].values : [];
    var nums = values.filter(function (v) { return typeof v === 'number' && Number.isFinite(v); });
    if (!nums.length) {
      fig.appendChild(svg);
      return;
    }
    var min = Math.min.apply(null, nums);
    var max = Math.max.apply(null, nums);
    if (min > 0) min = 0;
    if (min === max) max = min + 1;
    function x(i) { return P + (values.length <= 1 ? 0.5 : i / (values.length - 1)) * (W - 2 * P); }
    function y(v) { return P + (1 - (v - min) / (max - min)) * (H - 2 * P); }
    var d = paths(values, x, y);
    if (d) {
      svg.appendChild(el('path', {
        d: d, fill: 'none', stroke: cfg.series[0].color, 'stroke-width': 1.5,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    }
    fig.appendChild(svg);
  }

  function renderCharts() {
    var figures = document.querySelectorAll('[data-chart]');
    for (var i = 0; i < figures.length; i++) {
      var fig = figures[i];
      var cfg;
      try { cfg = JSON.parse(fig.getAttribute('data-chart')); } catch (err) { continue; }
      if (!cfg || !cfg.series || !cfg.labels) continue;
      if (cfg.type === 'spark') drawSpark(fig, cfg);
      else drawLine(fig, cfg);
    }
  }

  document.addEventListener('submit', function (event) {
    var form = event.target;
    var message = form && form.dataset ? form.dataset.confirm : null;
    if (message && !window.confirm(message)) event.preventDefault();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderCharts);
  else renderCharts();
})();

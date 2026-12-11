// Token Launch Radar — the page logic. Reads window.RADAR from data.js (written
// by main.ts from the same board as board.json), renders the ranked board, and
// gives every protocol a detail view with its value arithmetic and farm plan.
// No framework, no fetch, no network: everything is already on the page.

(function () {
  'use strict';
  var data = window.RADAR;
  if (!data) return;

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  // ---------------------------------------------------------- formatting
  function usd(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(v);
  }
  function pct(v) {
    if (v === null || v === undefined) return '<span class="flat">—</span>';
    var cls = v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat';
    var sign = v > 0 ? '+' : '';
    return '<span class="' + cls + '">' + sign + v.toFixed(1) + '%</span>';
  }
  function ageText(days) {
    if (days === null || days === undefined) return 'unrecorded';
    if (days >= 730) return (days / 365).toFixed(1) + ' yrs';
    if (days >= 60) return Math.round(days / 30) + ' mo';
    return days + ' days';
  }

  // ---------------------------------------------------------- header
  $('snapshot-line').textContent =
    'Snapshot ' + data.as_of + ' · ' + data.protocol_count + ' protocols · ' +
    data.pre_token_count + ' record no token · ' + data.live_count + ' already trade · watchlist floor ' + usd(data.floor_usd);

  var boardTvl = data.rows.reduce(function (sum, r) { return sum + r.tvl_usd; }, 0);
  var boardValue = data.rows.reduce(function (sum, r) { return sum + r.implied_value_usd; }, 0);
  $('kpis').innerHTML = [
    [data.rows.length, 'protocols ranked'],
    [data.watchlist_count, 'on the watchlist'],
    [usd(boardTvl), 'TVL on the board'],
    [usd(boardValue), 'combined implied value'],
  ].map(function (kpi) {
    return '<div class="kpi"><div class="kpi-value">' + kpi[0] + '</div><div class="kpi-label">' + kpi[1] + '</div></div>';
  }).join('');

  // The category ratios the model actually used, most-peered first.
  $('ratio-chips').innerHTML = data.ratios.slice(0, 6).map(function (r) {
    return '<span class="chip">' + esc(r.category) + ' <b>' + r.ratio.toFixed(2) + '×</b> · ' + r.peers + ' live peers</span>';
  }).join('') + '<span class="chip">all live protocols <b>' + data.global_ratio.toFixed(2) + '×</b> fallback</span>';

  // ---------------------------------------------------------- controls
  var categories = [];
  var chains = [];
  data.rows.forEach(function (r) {
    if (categories.indexOf(r.category) === -1) categories.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) === -1) chains.push(c); });
  });
  categories.sort();
  chains.sort();
  $('cat').innerHTML = '<option value="">All categories</option>' +
    categories.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
  $('chain').innerHTML = '<option value="">All chains</option>' +
    chains.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');

  var state = { q: '', cat: '', chain: '', min: 0, sort: 'rank', watchOnly: false, selected: null };
  var maxImplied = data.rows.length ? data.rows[0].implied_value_usd : 1;

  var SORTERS = {
    rank: function (a, b) { return a.rank - b.rank; },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
    change: function (a, b) { return (b.change_7d === null ? -999 : b.change_7d) - (a.change_7d === null ? -999 : a.change_7d) || a.rank - b.rank; },
    age: function (a, b) { return (b.age_days === null ? -1 : b.age_days) - (a.age_days === null ? -1 : a.age_days) || a.rank - b.rank; },
    signal: function (a, b) { return b.signal - a.signal || a.rank - b.rank; },
  };

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    return data.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (r.implied_value_usd < state.min) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + r.category).toLowerCase().indexOf(q) === -1) return false;
      return true;
    }).sort(SORTERS[state.sort]);
  }

  // ---------------------------------------------------------- board
  function rowHtml(r) {
    var badge = r.watchlist
      ? '<span class="badge">Watchlist</span>'
      : '<span class="badge early">Early</span>';
    var chainText = r.chains.length === 0 ? '—'
      : esc(r.chains[0]) + (r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '');
    var barWidth = Math.max(2, Math.round(72 * Math.log10(r.implied_value_usd + 1) / Math.log10(maxImplied + 1)));
    return '<tr data-slug="' + esc(r.slug) + '"' +
      (r.rank <= 3 ? ' class="top3' + (state.selected === r.slug ? ' selected' : '') + '"' :
        state.selected === r.slug ? ' class="selected"' : '') + '>' +
      '<td class="rank-cell">#' + r.rank + '</td>' +
      '<td><span class="proto-name">' + esc(r.name) + '</span>' + badge +
      '<span class="proto-slug">' + esc(r.slug) + ' · records no token</span></td>' +
      '<td class="cat-cell">' + esc(r.category) + '</td>' +
      '<td class="chain-cell">' + chainText + '</td>' +
      '<td class="num">' + usd(r.tvl_usd) + '</td>' +
      '<td class="num">' + pct(r.change_7d) + '</td>' +
      '<td class="num">' + ageText(r.age_days) + '</td>' +
      '<td class="num value-cell">' + usd(r.implied_value_usd) +
      '<span class="value-bar" style="width:' + barWidth + 'px"></span></td>' +
      '<td class="num"><span class="signal' + (r.signal >= 75 ? ' hot' : '') + '">' +
      '<span class="signal-track"><span class="signal-fill" style="width:' + r.signal + '%"></span></span>' +
      r.signal + '</span></td></tr>';
  }

  function renderBoard() {
    var rows = visibleRows();
    $('board-body').innerHTML = rows.map(rowHtml).join('');
    $('empty').hidden = rows.length > 0;
    var watchShown = rows.filter(function (r) { return r.watchlist; }).length;
    $('result-line').textContent =
      'Showing ' + rows.length + ' of ' + data.rows.length + ' ranked protocols · ' +
      watchShown + ' watchlist · ' + (rows.length - watchShown) + ' early · sorted by ' +
      $('sort').options[$('sort').selectedIndex].text.toLowerCase() + ' · click a row for its farm plan';
    document.querySelectorAll('#board th.sortable').forEach(function (th) {
      th.classList.toggle('sorted', th.getAttribute('data-sort') === state.sort);
    });
  }

  // ---------------------------------------------------------- detail drawer
  function openDetail(slug) {
    var r = null;
    data.rows.forEach(function (row) { if (row.slug === slug) r = row; });
    if (!r) return;
    state.selected = slug;
    var peers = data.peers[r.category] || [];
    var ratioNote = r.ratio_peers > 0
      ? 'median of ' + r.ratio_peers + ' live ' + esc(r.category) + ' peers'
      : 'global live median — too few live ' + esc(r.category) + ' peers to trust a category figure';
    var peersHtml = peers.length
      ? '<h3>Priced like these live peers</h3><table class="peers"><thead><tr><th>Protocol</th>' +
        '<th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap/TVL</th></tr></thead><tbody>' +
        peers.map(function (p) {
          return '<tr><td>' + esc(p.name) + '</td><td class="num">' + usd(p.tvl_usd) +
            '</td><td class="num">' + usd(p.mcap_usd) + '</td><td class="num">' + p.ratio.toFixed(2) + '×</td></tr>';
        }).join('') + '</tbody></table>'
      : '';
    $('drawer-body').innerHTML =
      '<div class="drawer-rank">Rank #' + r.rank + (r.watchlist ? ' · Watchlist' : ' · Early, below the floor') + '</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<p class="drawer-sub">' + esc(r.slug) + ' · ' + esc(r.category) + ' · records no token · ' +
      esc(r.chains.join(', ') || 'no chain recorded') + '</p>' +
      '<div class="facts">' +
      '<div class="fact"><div class="fact-value">' + usd(r.tvl_usd) + '</div><div class="fact-label">TVL</div></div>' +
      '<div class="fact"><div class="fact-value">' + (r.change_7d === null ? '—' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</div><div class="fact-label">7-day TVL</div></div>' +
      '<div class="fact"><div class="fact-value">' + ageText(r.age_days) + '</div><div class="fact-label">No-token age</div></div>' +
      '<div class="fact"><div class="fact-value">' + r.chains.length + '</div><div class="fact-label">Chains</div></div>' +
      '<div class="fact"><div class="fact-value">' + r.signal + '/100</div><div class="fact-label">Signal</div></div>' +
      '<div class="fact"><div class="fact-value">' + usd(r.implied_value_usd) + '</div><div class="fact-label">Implied value</div></div>' +
      '</div>' +
      '<h3>How the implied value is built</h3>' +
      '<div class="arithmetic">' +
      usd(r.tvl_usd) + ' TVL<br>' +
      '× ' + r.ratio.toFixed(3) + ' category ratio <span class="note">(' + ratioNote + ')</span><br>' +
      '× ' + r.growth_factor.toFixed(3) + ' growth <span class="note">(seven-day TVL change, damped)</span><br>' +
      '× ' + r.endurance_factor.toFixed(3) + ' endurance <span class="note">(' + ageText(r.age_days) + ' with no token recorded)</span><br>' +
      '= <span class="total">' + usd(r.implied_value_usd) + '</span> <span class="note">if a token launched at today\u2019s record</span>' +
      '</div>' +
      '<h3>How to farm it</h3>' +
      '<ol class="farm">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      peersHtml +
      '<p class="fine-print">The snapshot records no token for ' + esc(r.name) + '; that is DefiLlama\u2019s record, not proof none exists. ' +
      'The implied value is this radar\u2019s claim, not a prediction that a token will launch, and the farm plan is not financial advice.</p>';
    $('drawer').hidden = false;
    $('scrim').hidden = false;
    renderBoard();
  }

  function closeDetail() {
    state.selected = null;
    $('drawer').hidden = true;
    $('scrim').hidden = true;
    renderBoard();
  }

  // ---------------------------------------------------------- launched set
  $('live-body').innerHTML = data.live.map(function (p) {
    return '<tr><td><span class="proto-name">' + esc(p.name) + '</span>' +
      '<span class="proto-slug">' + esc(p.slug) + ' · token trades</span></td>' +
      '<td class="cat-cell">' + esc(p.category) + '</td>' +
      '<td class="num">' + usd(p.tvl_usd) + '</td>' +
      '<td class="num">' + usd(p.mcap_usd) + '</td>' +
      '<td class="num ratio-cell">' + p.ratio.toFixed(2) + '×</td></tr>';
  }).join('');

  // ---------------------------------------------------------- wiring
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; renderBoard(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('minval').addEventListener('change', function (e) { state.min = Number(e.target.value); renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });
  $('watch-only').addEventListener('change', function (e) { state.watchOnly = e.target.checked; renderBoard(); });
  document.querySelectorAll('#board th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      state.sort = th.getAttribute('data-sort');
      $('sort').value = state.sort;
      renderBoard();
    });
  });
  $('board-body').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });
  $('drawer-close').addEventListener('click', closeDetail);
  $('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  // Deep links: #p=<slug> opens a detail, #cat=<category> and #watch=1 filter.
  // The screenshots are taken through these, so they show real page states.
  function applyHash() {
    var hash = window.location.hash.replace(/^#/, '');
    var params = {};
    hash.split('&').forEach(function (pair) {
      var at = pair.indexOf('=');
      if (at > 0) params[pair.slice(0, at)] = decodeURIComponent(pair.slice(at + 1));
    });
    if (params.cat && categories.indexOf(params.cat) !== -1) {
      state.cat = params.cat;
      $('cat').value = params.cat;
    }
    if (params.chain && chains.indexOf(params.chain) !== -1) {
      state.chain = params.chain;
      $('chain').value = params.chain;
    }
    if (params.watch === '1') {
      state.watchOnly = true;
      $('watch-only').checked = true;
    }
    if (params.q) {
      state.q = params.q;
      $('q').value = params.q;
    }
    renderBoard();
    if (params.p) openDetail(params.p);
  }

  applyHash();
})();

/**
 * Spin & Win for signed-in customers (2026-12-24).
 * The server decides every spin; this page only turns the wheel to the
 * segment it is given.
 * Depends on: config.js, auth-api.js, shop-common.js, address-api.js, qrcode
 */
(function () {
  'use strict';

  var K = ShopKit, esc = K.esc;
  var $ = function (id) { return document.getElementById(id); };
  var CODE_KEY = 'hairlux.spin.code';   // left by spin.html, so a sign-in on the way doesn't lose it
  var COLORS = ['#e91e63', '#9d8248', '#9c27b0', '#0277bd', '#2e7d32', '#d84315', '#3949ab', '#00796b'];
  var STATUS = {
    PENDING: ['Choose how to get it', 'gold'], CLAIMED: ['Claimed', 'gold'], PROCESSING: ['Being prepared', 'gold'], READY: ['Ready for collection', 'ok'],
    OUT_FOR_DELIVERY: ['On the way', 'gold'], DELIVERED: ['Delivered', 'ok'], REDEEMED: ['Received', 'ok'], EXPIRED: ['Expired', 'bad'], CANCELLED: ['Cancelled', 'bad'],
  };
  var WORKS = { SHOP: 'in the shop', SERVICES: 'on services', ACADEMY: 'at the academy' };
  var _s = null, _spinning = false, _key = null, _turn = 0;

  function day(v) { return v ? new Date(v).toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' }) : ''; }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function pill(s, w) { var x = s === 'PENDING' && w && w.redemption === 'BRANCH' ? ['Collect at a branch', 'gold'] : STATUS[s] || [s, '']; return '<span class="pill ' + x[1] + '">' + esc(x[0]) + '</span>'; }
  function post(path, body) { return K.api(path, { method: 'POST', body: JSON.stringify(body || {}) }); }
  function newKey() { return window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'k' + Date.now() + Math.random().toString(36).slice(2, 12); }
  function show(view) {
    ['home', 'play', 'wins', 'win'].forEach(function (v) { $('sw-' + v).hidden = v !== view; });
    $('tab-play').classList.toggle('active', view === 'home' || view === 'play');
    $('tab-wins').classList.toggle('active', view === 'wins' || view === 'win');
  }
  function note(cls, text) { return '<div class="note ' + cls + '">' + esc(text) + '</div>'; }

  // ── Campaigns and code ────────────────────────────────────────────────
  async function home() {
    show('home');
    try {
      var list = await K.api('/spin-win/campaigns');
      $('sw-list').innerHTML = list.length ? '<div class="olist">' + list.map(function (c) {
        var when = c.state === 'UPCOMING' ? 'Starts ' + K.dateTime(c.startsAt) : c.state === 'PAUSED' ? 'Paused for now' : 'Ends ' + K.dateTime(c.endsAt);
        return '<div class="ocard">' + (c.bannerUrl ? '<img class="sw-banner" src="' + esc(c.bannerUrl) + '" alt="">' : '') +
          '<div class="top"><strong>' + esc(c.name) + '</strong><span class="pill gold">' + plural(c.spinsLeft, 'spin') + (c.entered ? ' left' : ' free') + '</span></div>' +
          (c.description ? '<div class="muted">' + esc(c.description) + '</div>' : '') + '<div class="small muted">' + esc(when) + '</div>' +
          (c.entered ? '<div><button class="btn-shop sm" data-play="' + c.id + '">Open the wheel</button></div>' : c.state === 'RUNNING' ? '<div class="small">Enter the campaign code above to play.</div>' : '') + '</div>';
      }).join('') + '</div>' : '<div class="empty-box">No campaign is on right now. Look out for the next one!</div>';
    } catch (e) { $('sw-list').innerHTML = note('bad', K.errMsg(e)); }
  }
  async function enter() {
    var code = $('sw-code').value.trim(), btn = $('sw-enter');
    $('sw-code-error').innerHTML = '';
    if (!code) { $('sw-code-error').innerHTML = note('bad', 'Enter the campaign code.'); return; }
    btn.disabled = true;
    try { play(await post('/spin-win/enter', { code: code })); $('sw-code').value = ''; }
    catch (e) { $('sw-code-error').innerHTML = note('bad', K.errMsg(e)); }
    finally { btn.disabled = false; }
  }

  // ── The wheel ─────────────────────────────────────────────────────────
  function wheelSvg(segs) {
    var n = segs.length, a = 2 * Math.PI / n, c = 0;
    var pt = function (r, t) { return (200 + r * Math.sin(t)).toFixed(2) + ' ' + (200 - r * Math.cos(t)).toFixed(2); };
    return '<svg viewBox="0 0 400 400" role="img" aria-label="Prize wheel">' + segs.map(function (s, i) {
      var prize = s.kind === 'PRIZE', fill = prize ? (/^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : COLORS[c++ % COLORS.length]) : '#f6f1e6';
      var light = !prize || parseInt(fill.slice(1, 3), 16) * 0.3 + parseInt(fill.slice(3, 5), 16) * 0.59 + parseInt(fill.slice(5, 7), 16) * 0.11 > 160;
      var label = s.label.length > 18 ? s.label.slice(0, 17) + '…' : s.label;
      return '<path d="M200 200 L' + pt(198, i * a) + ' A198 198 0 0 1 ' + pt(198, (i + 1) * a) + ' Z" fill="' + fill + '" stroke="#fff" stroke-width="2"/>' +
        '<text x="200" y="200" transform="rotate(' + ((i + .5) * 360 / n - 90) + ' 200 200) translate(182 0)" text-anchor="end" dominant-baseline="middle" font-size="' + (n > 14 ? 11 : 14) + '" font-weight="600" fill="' + (light ? '#1f2328' : '#fff') + '">' + esc(label) + '</text>';
    }).join('') + '<circle cx="200" cy="200" r="26" fill="#1f2328" stroke="#fff" stroke-width="4"/></svg>';
  }
  function play(s) {
    _s = s; _turn = 0; _key = null; show('play');
    var c = s.campaign;
    $('sw-play').innerHTML = '<a href="#" class="back-link" data-home>&larr; All campaigns</a><div class="panel sw-play">' +
      (c.bannerUrl ? '<img class="sw-banner" src="' + esc(c.bannerUrl) + '" alt="">' : '') + '<h2 class="h-m">' + esc(c.name) + '</h2>' + (c.description ? '<p class="muted">' + esc(c.description) + '</p>' : '') +
      '<div class="sw-wheel" id="sw-wheel">' + (s.wheel.length ? wheelSvg(s.wheel) : '') + '</div><div class="sw-left" id="sw-left"></div>' +
      '<button class="btn-shop" id="sw-spin" style="min-width:200px">Spin</button><div class="sw-result" id="sw-result" aria-live="polite"></div>' +
      '<div class="sw-terms">Winning is random and not guaranteed.' + (c.terms ? '\n\n' + esc(c.terms) : '') + '</div></div>';
    $('sw-wheel').hidden = !s.wheel.length;
    state();
    if (s.cannotSpinReason) $('sw-result').innerHTML = note('info', s.cannotSpinReason);
  }
  function state() {
    $('sw-left').textContent = _s.canSpin || _spinning || !_s.spinsLeft ? plural(_s.spinsLeft, 'spin') + ' left' : ''; // spins that can't be used aren't offered
    $('sw-spin').disabled = _spinning || !_s.canSpin;
    $('sw-spin').hidden = !_s.canSpin && !_spinning;
  }
  async function spin() {
    if (_spinning || !_s.canSpin) return;
    _spinning = true; state(); $('sw-result').innerHTML = '';
    // Kept until a reply arrives: trying again after a lost connection gives the same result and uses no extra spin.
    _key = _key || newKey();
    var r;
    try { r = await post('/spin-win/campaigns/' + _s.campaign.id + '/spin', { requestKey: _key }); _key = null; }
    catch (e) {
      if (e && e.status) _key = null;
      _spinning = false; $('sw-result').innerHTML = note('bad', K.errMsg(e));
      try { var fresh = await K.api('/spin-win/campaigns/' + _s.campaign.id); Object.assign(_s, fresh); } catch (_) { /* keep what we have */ }
      state(); return;
    }
    // The wheel the result belongs to, turned so its segment stops under the pointer.
    var box = $('sw-wheel'), n = r.wheel.length;
    box.innerHTML = wheelSvg(r.wheel);
    var svg = box.firstChild, from = _turn % 360;
    svg.style.transition = 'none'; svg.style.transform = 'rotate(' + from + 'deg)'; void svg.getBoundingClientRect(); svg.style.transition = '';
    _turn = 360 * 6 - (r.segmentIndex + .5) * 360 / n;
    svg.style.transform = 'rotate(' + _turn + 'deg)';
    var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    await new Promise(function (ok) { setTimeout(ok, still ? 1600 : 4700); });
    _spinning = false; _s.spinsLeft = r.spinsLeft; _s.canSpin = r.canSpin; state();
    $('sw-result').innerHTML = r.won
      ? '<div class="note ok"><strong>You won!</strong><div class="sw-prize">' + esc(r.win.prize.name) + '</div>' + (r.win.status === 'REDEEMED' ? 'It has been added to your account.' : 'It is in My Winnings.') + '</div><button class="btn-shop" data-win="' + r.win.id + '">See my prize</button>' + (r.canSpin ? '' : '<p class="small muted" style="margin-top:10px">' + esc(r.cannotSpinReason || '') + '</p>')
      : note('info', 'Not this time.' + (r.canSpin ? ' Spin again!' : ' ' + (r.cannotSpinReason || '')));
  }

  // ── My Winnings ───────────────────────────────────────────────────────
  async function winnings() {
    show('wins'); $('sw-wins').innerHTML = '<div class="spin"></div>';
    try {
      var list = await K.api('/spin-win/winnings');
      $('sw-wins').innerHTML = list.length ? '<div class="olist">' + list.map(function (w) {
        return '<button class="ocard" data-win="' + w.id + '"><span class="top"><strong>' + esc(w.prize.name) + '</strong>' + pill(w.status, w) + '</span><span class="small muted">' + esc(w.campaign.name) + ', won ' + day(w.wonAt) + (w.expiresAt && ['PENDING', 'CLAIMED', 'READY'].indexOf(w.status) >= 0 ? '. Valid until ' + day(w.expiresAt) : '') + '</span></button>';
      }).join('') + '</div>' : '<div class="empty-box">You have not won a prize yet.</div>';
    } catch (e) { $('sw-wins').innerHTML = note('bad', K.errMsg(e)); }
  }
  async function openWin(id) {
    show('win'); $('sw-win').innerHTML = '<div class="spin"></div>';
    try { await renderWin(await K.api('/spin-win/winnings/' + encodeURIComponent(id))); }
    catch (e) { $('sw-win').innerHTML = '<a href="#" class="back-link" data-wins>&larr; My Winnings</a>' + note('bad', K.errMsg(e)); }
  }
  function qr(text) { if (typeof qrcode === 'undefined') return ''; var q = qrcode(0, 'M'); q.addData(text); q.make(); return '<div class="sw-qr">' + q.createSvgTag({ cellSize: 6, margin: 1, scalable: true }) + '</div>'; }
  async function renderWin(w) {
    var fact = function (k, v) { return v ? '<div><b>' + k + '</b>' + v + '</div>' : ''; }, html = '';
    var on = ['PENDING', 'CLAIMED', 'PROCESSING', 'READY'].indexOf(w.status) >= 0;
    if (w.coupon) html += '<div class="dcode"><div class="small">Your code</div><div class="digits sw-digits">' + esc(w.coupon.code) + '</div>' + (w.status === 'CLAIMED' ? '<button class="btn-shop ghost sm" data-copy="' + esc(w.coupon.code) + '">Copy code</button></div><p class="small muted">' +
      (w.prize.kind === 'FREE_PRODUCT' ? 'Add the product to your cart in the shop and enter this code at checkout. You pay only for delivery.' : w.prize.kind === 'FREE_DELIVERY' ? 'Enter this code at checkout in the shop. Delivery will be free.' : 'Use it once ' + w.coupon.worksOn.map(function (x) { return WORKS[x] || x; }).join(' or ') + '.') + '</p>' : '</div>');
    if (w.redemptionCode) html += '<div class="dcode"><div class="small">Show this to our staff at the branch</div>' + qr(w.redemptionCode) + '<div class="digits sw-digits">' + esc(w.redemptionCode) + '</div></div>';
    html += '<div class="sw-facts">' + fact('Campaign', esc(w.campaign.name)) + fact('Valid until', on && !w.delivery && w.expiresAt ? K.dateTime(w.expiresAt) : '') + fact('Collect at', w.branch && esc(w.branch.name + ', ' + w.branch.address)) +
      (w.delivery ? fact('Deliver to', esc([w.delivery.recipientName, w.delivery.recipientPhone, w.delivery.address, w.delivery.city, w.delivery.state].filter(Boolean).join(', '))) + fact('Delivery update', esc(w.delivery.trackingInfo)) : '') + fact('Instructions', esc(w.instructions)) + '</div>';

    var choices = w.redemptionOptions;
    if (choices.length) {
      var text = { DIGITAL: ['Online coupon', 'Order it from the shop with a code'], BRANCH: ['Collect at a branch', 'Free'], DELIVERY: ['Home delivery', w.deliveryFee ? K.ngn(w.deliveryFee) + ' from your wallet' : 'Free'] };
      html += '<form id="claim"><h3 class="h-s">' + (w.status === 'PENDING' ? 'How do you want to get it?' : 'Change the branch') + '</h3>' + choices.map(function (m) {
        return '<label class="opt"><input type="radio" name="method" value="' + m + '"><span><span class="t">' + text[m][0] + '</span><span class="d" style="display:block">' + esc(text[m][1]) + '</span></span></label>';
      }).join('') + '<div id="claim-more"></div><div id="claim-error"></div><button class="btn-shop block" id="claim-go">Confirm</button></form>';
    }
    html += '<h3 class="h-s" style="margin-top:18px">History</h3><ul class="sw-hist">' + w.history.map(function (h) { return '<li>' + esc(h.status === 'PENDING' ? 'Won' : (STATUS[h.status] || [h.status])[0]) + ' <span class="muted">' + K.dateTime(h.at) + '</span></li>'; }).join('') + '</ul>';
    $('sw-win').innerHTML = '<a href="#" class="back-link" data-wins>&larr; My Winnings</a><div class="panel">' + (w.prize.imageUrl ? '<img class="sw-banner" src="' + esc(w.prize.imageUrl) + '" alt="">' : '') + '<div class="top" style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap"><div class="sw-prize">' + esc(w.prize.name) + '</div>' + pill(w.status, w) + '</div>' + (w.prize.description ? '<p class="muted">' + esc(w.prize.description) + '</p>' : '') + html + '</div>';
    if (choices.length) claimForm(w);
  }
  function claimForm(w) {
    var form = $('claim'), addresses = null;
    var field = function (id, label, extra) { return '<label class="sw-field">' + label + '<input id="' + id + '" ' + (extra || '') + '></label>'; };
    async function more() {
      var m = form.method.value, box = $('claim-more');
      if (m === 'BRANCH') box.innerHTML = '<label class="sw-field">Branch<select id="cl-branch"><option value="">Choose a branch</option>' + w.collectionBranches.map(function (b) { return '<option value="' + b.id + '"' + (w.branch && w.branch.id === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>'; }).join('') + '</select></label>';
      else if (m === 'DELIVERY') {
        if (!addresses) { try { addresses = await K.api('/user/addresses'); addresses = Array.isArray(addresses) ? addresses : (addresses && addresses.addresses) || []; } catch (_) { addresses = []; } }
        if (form.method.value !== 'DELIVERY') return;
        box.innerHTML = '<label class="sw-field">Address<select id="cl-address">' + addresses.map(function (a) { return '<option value="' + a.id + '">' + esc((a.label ? a.label + ': ' : '') + a.fullAddress) + '</option>'; }).join('') + '<option value="">Another address</option></select></label><div id="cl-new">' +
          field('cl-full', 'Full address', 'maxlength="300"') + field('cl-city', 'City', 'maxlength="80"') + field('cl-state', 'State', 'maxlength="80"') + '</div>' + field('cl-phone', 'Phone for the delivery', 'type="tel" maxlength="20" placeholder="Your own number if left empty"');
        var sel = $('cl-address'), sync = function () { $('cl-new').hidden = !!sel.value; }; sel.addEventListener('change', sync); sync();
      } else box.innerHTML = '';
    }
    form.addEventListener('change', function (e) { if (e.target.name === 'method') more(); });
    if (form.querySelectorAll('[name=method]').length === 1) { form.querySelector('[name=method]').checked = true; more(); }
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var m = (form.querySelector('[name=method]:checked') || {}).value, p = { method: m }, bad = '';
      var val = function (id) { return $(id).value.trim(); };
      if (!m) bad = 'Choose how you want to get it.';
      else if (m === 'BRANCH') { if (val('cl-branch')) p.branchId = val('cl-branch'); else bad = 'Choose a branch.'; }
      else if (m === 'DELIVERY') {
        if (val('cl-address')) p.addressId = val('cl-address');
        else { p.fullAddress = val('cl-full'); p.city = val('cl-city'); p.state = val('cl-state'); if (!p.fullAddress || !p.state) bad = 'Enter the full address and state.'; }
        if (val('cl-phone')) p.recipientPhone = val('cl-phone');
      }
      if (bad) { $('claim-error').innerHTML = note('bad', bad); return; }
      if (m === 'DELIVERY' && w.deliveryFee && !confirm('Pay ' + K.ngn(w.deliveryFee) + ' from your wallet for the delivery?')) return;
      $('claim-go').disabled = true; $('claim-error').innerHTML = '';
      try { await renderWin(await post('/spin-win/winnings/' + w.id + '/claim', p)); K.toast('Done.', 'success'); }
      catch (x) { $('claim-error').innerHTML = note('bad', K.errMsg(x)); $('claim-go').disabled = false; }
    });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-play],[data-home],[data-win],[data-wins],[data-copy],#sw-spin,#tab-play,#tab-wins'); if (!t || _spinning) { if (t && t.tagName === 'A') e.preventDefault(); return; }
    if (t.tagName === 'A') e.preventDefault();
    if (t.dataset.play) K.api('/spin-win/campaigns/' + t.dataset.play).then(play).catch(function (x) { K.toast(K.errMsg(x), 'error'); });
    else if (t.dataset.win) openWin(t.dataset.win);
    else if (t.dataset.copy) navigator.clipboard.writeText(t.dataset.copy).then(function () { K.toast('Code copied.', 'success'); }, function () { K.toast('Press and hold the code to copy it.', 'info'); });
    else if (t.id === 'sw-spin') spin();
    else if ('wins' in t.dataset || t.id === 'tab-wins') winnings();
    else home();
  });

  document.addEventListener('DOMContentLoaded', function () {
    var q = new URLSearchParams(location.search), code = q.get('code') || '';
    try { if (code) localStorage.setItem(CODE_KEY, code); else code = localStorage.getItem(CODE_KEY) || ''; } catch (_) { /* storage blocked */ }
    if (typeof APIHelper === 'undefined' || !APIHelper.isAuthenticated()) return; // app-auth.js sends them to sign in
    try { localStorage.removeItem(CODE_KEY); } catch (_) { /* storage blocked */ }
    $('sw-form').addEventListener('submit', function (e) { e.preventDefault(); enter(); });
    if (q.get('win')) return openWin(q.get('win'));
    if (q.get('view') === 'winnings') return winnings();
    home();
    if (code) { $('sw-code').value = code.slice(0, 30); enter(); }
  });
})();

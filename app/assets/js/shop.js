/**
 * Hairlux web shop: product list, product details and cart.
 * Lists the web catalogue (channel=web): Hairlux stock plus approved
 * marketplace products, all sold by Hairlux.
 *
 * Runs on the public /shop.html (anyone can browse, search and open a
 * product; adding to the cart asks guests to sign in and brings them back
 * to the product) and on app/shop.html inside the customer dashboard.
 * Links: shop.html?product=<id> opens a product, ?category=<id> lists a
 * category, ?q=<text> searches, ?saved=1 shows the wishlist (push
 * notifications for a product or category link here too).
 *
 * Wishlist: a heart on each product saves it (signed-in customers; guests
 * are asked to sign in and come back). The "Saved" chip lists saved items.
 */
(function () {
  'use strict';
  var K = ShopKit, esc = K.esc;
  var $ = function (id) { return document.getElementById(id); };
  var state = { cat: '', q: '', sort: '', page: 1, items: [], meta: null, saved: false, wish: {} };
  var timer = null;
  // Page is app/shop.html (dashboard) or /shop.html (public site root).
  var IN_APP = /\/app\//.test(location.pathname);
  var ROOT = IN_APP ? '../' : '';
  var APP = IN_APP ? '' : 'app/';
  function signedIn() { return typeof APIHelper !== 'undefined' && APIHelper.isAuthenticated(); }
  /** Sign-in and sign-up links that return to this product on the public shop. */
  function authLinks(productId) {
    var back = encodeURIComponent('shop.html' + (productId ? '?product=' + encodeURIComponent(productId) : ''));
    return { login: ROOT + 'log-in.html?returnTo=' + back, signup: ROOT + 'sign-up.html?returnTo=' + back };
  }

  function sorted(list) {
    var l = list.slice();
    if (state.sort === 'price-asc') l.sort(function (a, b) { return a.price - b.price; });
    if (state.sort === 'price-desc') l.sort(function (a, b) { return b.price - a.price; });
    return l;
  }

  function flag(p) {
    if (!p.inStock) return 'Out of stock';
    if (p.deliveryAvailable === false) return 'Delivery unavailable';
    return '';
  }

  // ------------------------------------------------------------- wishlist
  var HEART = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.8 4.3 7.2C19.5 16.4 12 21 12 21z"/></svg>';
  function isSaved(id) { return !!state.wish[id]; }
  function heart(id, big) {
    var on = isSaved(id);
    return '<span class="wish' + (on ? ' on' : '') + (big ? ' big' : '') + '" role="button" tabindex="0" data-wish="' + esc(id) + '"' +
      ' aria-pressed="' + on + '" aria-label="' + (on ? 'Remove from wishlist' : 'Save to wishlist') + '" title="' + (on ? 'Saved: tap to remove' : 'Save to wishlist') + '">' +
      HEART + (big ? '<span>' + (on ? 'Saved' : 'Save') + '</span>' : '') + '</span>';
  }
  function paintHearts(id) {
    document.querySelectorAll('[data-wish="' + id.replace(/"/g, '') + '"]').forEach(function (el) {
      el.outerHTML = heart(id, el.classList.contains('big'));
    });
  }
  async function loadWish() {
    if (!signedIn()) return;
    try {
      var ids = await K.api('/shop/wishlist/ids');
      state.wish = {};
      (ids || []).forEach(function (id) { state.wish[id] = true; });
      Object.keys(state.wish).forEach(paintHearts);
    } catch (_) { /* hearts just start empty */ }
  }
  async function toggleWish(id) {
    if (!signedIn()) {
      K.toast('Sign in to save items to your wishlist.', 'info');
      setTimeout(function () { location.href = authLinks(id).login; }, 600);
      return;
    }
    var on = !isSaved(id);
    if (on) state.wish[id] = true; else delete state.wish[id];
    paintHearts(id);
    try {
      await K.api('/shop/wishlist/' + encodeURIComponent(id), { method: on ? 'POST' : 'DELETE' });
      K.toast(on ? 'Saved to your wishlist' : 'Removed from your wishlist', 'success');
      if (state.saved && !on) loadSaved();
    } catch (e) {
      if (on) delete state.wish[id]; else state.wish[id] = true;
      paintHearts(id);
      K.toast(K.errMsg(e), 'error');
    }
  }
  /** The "Saved" view: the customer's wishlist. */
  async function loadSaved() {
    $('more').hidden = true;
    $('grid').innerHTML = '<div class="spin"></div>';
    try {
      var list = await K.api('/shop/wishlist?channel=web');
      state.items = (list || []).map(function (i) { return i.product; }).filter(Boolean);
      state.items.forEach(function (p) { state.wish[p.id] = true; });
      $('grid').innerHTML = state.items.length
        ? '<div class="pgrid">' + sorted(state.items).map(card).join('') + '</div>'
        : '<div class="empty-box"><h3>Nothing saved yet</h3><p>Tap the heart on a product to save it here for later.</p></div>';
    } catch (e) {
      $('grid').innerHTML = '<div class="note bad">' + esc(K.errMsg(e)) + '</div>';
    }
  }

  function card(p) {
    var f = flag(p);
    return '<button class="pcard" type="button" data-id="' + esc(p.id) + '">' +
      '<div class="ph" style="' + (p.imageUrl ? "background-image:url('" + esc(p.imageUrl) + "')" : '') + '">' + (f ? '<span class="flag">' + esc(f) + '</span>' : '') + heart(p.id) + '</div>' +
      '<div class="body"><div class="cat">' + esc(p.category ? p.category.name : '') + '</div><div class="name">' + esc(p.name) + '</div>' +
      '<div class="price">' + K.ngn(p.price) + '</div></div></button>';
  }

  async function load(more) {
    if (!more) { state.page = 1; state.items = []; $('grid').innerHTML = '<div class="spin"></div>'; }
    try {
      var q = new URLSearchParams({ channel: 'web', page: state.page, limit: 24 });
      if (state.cat) q.set('categoryId', state.cat);
      if (state.q) q.set('search', state.q);
      var res = await K.api('/shop/products?' + q.toString());
      state.items = state.items.concat(res.data || []);
      state.meta = res.meta;
      $('more').hidden = !res.meta || res.meta.page >= res.meta.totalPages;
      if (!state.items.length) {
        $('grid').innerHTML = '<div class="empty-box"><h3>No products found</h3><p>Try another search or category.</p></div>';
        return;
      }
      $('grid').innerHTML = '<div class="pgrid">' + sorted(state.items).map(card).join('') + '</div>';
    } catch (e) {
      $('grid').innerHTML = '<div class="note bad">' + esc(K.errMsg(e)) + '</div>';
    }
  }

  async function loadCategories() {
    try {
      var cats = await K.api('/shop/categories');
      $('cats').innerHTML = '<button class="chip' + (state.saved || state.cat ? '' : ' active') + '" data-cat="">All</button>' +
        '<button class="chip chip-saved' + (state.saved ? ' active' : '') + '" data-saved="1">' + HEART + ' Saved</button>' + (cats || []).map(function (c) {
        return '<button class="chip' + (!state.saved && state.cat === c.id ? ' active' : '') + '" data-cat="' + esc(c.id) + '">' + esc(c.name) + '</button>';
      }).join('');
    } catch (_) { /* categories are optional */ }
  }

  // ------------------------------------------------------------- overlay
  function openOverlay() { $('overlay').classList.add('open'); document.body.style.overflow = 'hidden'; }
  function closeAll() {
    $('overlay').classList.remove('open'); $('pmodal').classList.remove('open'); $('drawer').classList.remove('open');
    document.body.style.overflow = '';
  }

  /** Opens a product from the list, or fetches it (shared links). */
  async function openProduct(id) {
    var p = state.items.find(function (x) { return x.id === id; });
    if (!p) {
      try {
        p = await K.api('/shop/products/' + encodeURIComponent(id) + '?channel=web');
      } catch (e) {
        K.toast('That product is no longer available.', 'error');
        return;
      }
      if (!p || !p.id) return;
    }
    showProduct(p);
  }

  function showProduct(p) {
    var imgs = (p.images || []).map(function (i) { return i.url; }).filter(Boolean);
    if (!imgs.length && p.imageUrl) imgs = [p.imageUrl];
    var f = flag(p);
    var qty = 1;
    var max = Math.max(1, Math.min(99, p.stock || 1));
    $('pmodal').innerHTML = '<div style="display:flex;justify-content:flex-end;padding:10px 12px 0"><button class="x-btn" data-close aria-label="Close">&times;</button></div>' +
      '<div class="pdetail"><div><div class="main-img" id="main-img" style="' + (imgs[0] ? "background-image:url('" + esc(imgs[0]) + "')" : '') + '"></div>' +
      (imgs.length > 1 ? '<div class="thumbs">' + imgs.map(function (u, i) { return '<button type="button" class="' + (i ? '' : 'active') + '" data-img="' + esc(u) + '" style="background-image:url(\'' + esc(u) + '\')" aria-label="Photo ' + (i + 1) + '"></button>'; }).join('') + '</div>' : '') + '</div>' +
      '<div><div class="small muted">' + esc(p.category ? p.category.name : '') + '</div><h2>' + esc(p.name) + '</h2><div class="price">' + K.ngn(p.price) + '</div>' +
      (signedIn() && f ? '<div style="margin-bottom:12px">' + heart(p.id, true) + '</div>' : '') +
      (p.description ? '<div class="desc">' + esc(p.description) + '</div>' : '') +
      (f ? '<div class="note warn"><strong>' + esc(f) + '</strong>' + (p.inStock ? 'We cannot deliver this item yet. Please check back soon.' : 'This item will be back soon.') + '</div>' :
        (p.payOnDeliveryAllowed === false ? '<div class="small muted" style="margin-bottom:12px">Pay with your wallet. Pay on Delivery is not available for this item.</div>' : '') +
        (signedIn()
          ? '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div class="qty"><button type="button" id="q-minus" aria-label="Less">&minus;</button><span id="q-val">1</span><button type="button" id="q-plus" aria-label="More">+</button></div>' +
            '<button class="btn-shop" id="add" type="button">Add to cart</button>' + heart(p.id, true) + '</div>'
          : '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><a class="btn-shop" href="' + esc(authLinks(p.id).login) + '">Sign in to buy</a>' + heart(p.id, true) +
            '<a class="btn-shop ghost" href="' + esc(authLinks(p.id).signup) + '">Create an account</a></div>' +
            '<div class="small muted" style="margin-top:8px">Sign in to add items to your cart and order. You will come straight back to this product.</div>') +
        (p.stock <= 5 ? '<div class="small muted" style="margin-top:8px">Only ' + p.stock + ' left</div>' : '')) +
      '</div></div>';
    openOverlay();
    $('pmodal').classList.add('open');
    $('pmodal').querySelectorAll('[data-img]').forEach(function (b) {
      b.addEventListener('click', function () {
        $('main-img').style.backgroundImage = "url('" + b.dataset.img + "')";
        $('pmodal').querySelectorAll('[data-img]').forEach(function (x) { x.classList.toggle('active', x === b); });
      });
    });
    if ($('add')) {
      $('q-minus').addEventListener('click', function () { qty = Math.max(1, qty - 1); $('q-val').textContent = qty; });
      $('q-plus').addEventListener('click', function () { qty = Math.min(max, qty + 1); $('q-val').textContent = qty; });
      $('add').addEventListener('click', function () {
        K.addToCart(p, qty);
        closeAll();
        K.toast(p.name + ' added to your cart', 'success');
      });
    }
  }

  function renderCart() {
    var lines = K.readCart();
    var n = K.cartCount();
    $('cart-n').textContent = n;
    $('cart-fab').hidden = n === 0;
    $('cart-sub').textContent = K.ngn(K.cartSubtotal());
    $('go-checkout').style.pointerEvents = n ? '' : 'none';
    $('go-checkout').style.opacity = n ? '' : '.5';
    $('cart-lines').innerHTML = lines.length ? lines.map(function (l) {
      return '<div class="cart-line"><div class="img" style="' + (l.imageUrl ? "background-image:url('" + esc(l.imageUrl) + "')" : '') + '"></div>' +
        '<div><div class="nm">' + esc(l.name) + '</div><div class="meta">' + K.ngn(l.price) + ' each</div></div>' +
        '<div class="side"><div class="qty sm"><button type="button" data-dec="' + esc(l.productId) + '" aria-label="Less">&minus;</button><span>' + l.quantity + '</span><button type="button" data-inc="' + esc(l.productId) + '" aria-label="More">+</button></div>' +
        '<button class="link-btn" type="button" data-rm="' + esc(l.productId) + '">Remove</button></div></div>';
    }).join('') : '<div class="empty-box">Your cart is empty.</div>';
  }

  // ------------------------------------------------------------- events
  document.addEventListener('DOMContentLoaded', function () {
    if (typeof APIHelper === 'undefined') return;
    var params = new URLSearchParams(location.search);
    // Guests can browse; the cart and orders need an account.
    document.querySelectorAll('[data-signed-in]').forEach(function (el) { el.hidden = !signedIn(); });
    document.querySelectorAll('[data-guest]').forEach(function (el) { el.hidden = signedIn(); });
    if ($('go-checkout')) $('go-checkout').setAttribute('href', APP + 'checkout.html');
    // Lift the cart and product layers out of the page wrapper so they sit above the site navbar.
    ['overlay', 'pmodal', 'drawer', 'cart-fab'].forEach(function (id) { document.body.appendChild($(id)); });
    // Hearts anywhere (cards and product details) save or unsave; a heart on a card does not open the product.
    document.addEventListener('click', function (e) {
      var w = e.target.closest('[data-wish]');
      if (!w) return;
      e.preventDefault();
      e.stopPropagation();
      toggleWish(w.dataset.wish);
    }, true);
    document.addEventListener('keydown', function (e) {
      var w = e.target.closest && e.target.closest('[data-wish]');
      if (w && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); toggleWish(w.dataset.wish); }
    }, true);
    $('grid').addEventListener('click', function (e) {
      var c = e.target.closest('.pcard');
      if (c) openProduct(c.dataset.id);
    });
    $('cats').addEventListener('click', function (e) {
      var c = e.target.closest('.chip');
      if (!c) return;
      $('cats').querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('active', x === c); });
      if (c.dataset.saved) {
        if (!signedIn()) { K.toast('Sign in to see your wishlist.', 'info'); setTimeout(function () { location.href = authLinks().login.replace('shop.html', 'shop.html%3Fsaved%3D1'); }, 600); return; }
        state.saved = true;
        loadSaved();
        return;
      }
      state.saved = false;
      state.cat = c.dataset.cat;
      load();
    });
    $('q').addEventListener('input', function () {
      clearTimeout(timer);
      var v = this.value.trim();
      timer = setTimeout(function () {
        state.q = v;
        if (state.saved) { // searching goes back to the whole shop
          state.saved = false;
          $('cats').querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('active', x.dataset.cat === state.cat && !x.dataset.saved); });
        }
        load();
      }, 350);
    });
    $('sort').addEventListener('change', function () {
      state.sort = this.value;
      if (state.items.length) $('grid').innerHTML = '<div class="pgrid">' + sorted(state.items).map(card).join('') + '</div>';
    });
    $('more').addEventListener('click', function () { state.page++; load(true); });
    $('cart-fab').addEventListener('click', function () {
      if (!signedIn()) { location.href = authLinks().login; return; }
      renderCart(); openOverlay(); $('drawer').classList.add('open');
    });
    $('overlay').addEventListener('click', closeAll);
    document.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) closeAll(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
    $('cart-lines').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      var line = function (id) { return K.readCart().find(function (l) { return l.productId === id; }); };
      if (b.dataset.inc) { var a = line(b.dataset.inc); if (a) K.setQty(a.productId, a.quantity + 1); }
      if (b.dataset.dec) { var d = line(b.dataset.dec); if (d) K.setQty(d.productId, d.quantity - 1); }
      if (b.dataset.rm) K.setQty(b.dataset.rm, 0);
    });
    document.addEventListener('shop:cart', renderCart);
    renderCart();
    if (!signedIn()) $('cart-fab').hidden = true;
    if (params.get('q')) { state.q = params.get('q').trim(); $('q').value = state.q; }
    state.saved = params.get('saved') === '1' && signedIn();
    if (!state.saved && params.get('category')) state.cat = params.get('category').trim();
    loadCategories();
    if (state.saved) loadSaved(); else load();
    loadWish();
    if (params.get('product')) openProduct(params.get('product'));
  });
})();

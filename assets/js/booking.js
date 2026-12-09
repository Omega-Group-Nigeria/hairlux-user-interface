(function () {
  // ── Param decoder (XOR + base64, mirrors services.html encoder) ──
  const _KEY = 'hlx2024';
  const BOOKING_GATEWAY_STATE_KEY = 'hairlux.booking.gateway.pending';
  const BOOKING_GATEWAY_PROVIDER = 'monnify';

  function decodeBookingParams(str) {
    try {
      const hex = atob(str);
      let json = '';
      for (let i = 0; i < hex.length; i += 2) {
        json += String.fromCharCode(
          parseInt(hex.substr(i, 2), 16) ^ _KEY.charCodeAt((i / 2) % _KEY.length)
        );
      }
      return JSON.parse(json);
    } catch (e) { return null; }
  }

  // ── Resolve selected services ─────────────────────────────────────
  // Priority: sessionStorage → encoded ?d= param → legacy single params
  const params = new URLSearchParams(window.location.search);

  const allSelectedServices = (() => {
    // 1. sessionStorage (primary: written by services.html on Continue click)
    try {
      const stored = JSON.parse(sessionStorage.getItem('selectedServices') || 'null');
      if (Array.isArray(stored) && stored.length > 0) return stored;
    } catch (e) { }

    // 2. Encoded ?d= param (fallback for direct/shared links)
    const d = params.get('d');
    if (d) {
      try {
        const decoded = decodeBookingParams(decodeURIComponent(d));
        if (decoded && Array.isArray(decoded.services) && decoded.services.length > 0) {
          return decoded.services;
        }
      } catch (e) { }
    }

    // 3. Legacy single-service URL params (backwards compat)
    const id = params.get('serviceId') || '';
    const name = params.get('name') || '';
    const price = Number(params.get('price') || 0);
    const duration = Number(params.get('duration') || 0);
    if (id && name) return [{ id, name, price, duration }];

    return [];
  })();

  // ── Helpers ───────────────────────────────────────────────────────
  function getSelectedServices() { return allSelectedServices; }
  function getSelectedService() { return allSelectedServices[0] || null; }
  function normalizeServiceMode(value) {
    const mode = String(value || '').trim().toUpperCase();
    if (mode === 'HOME_SERVICE' || mode === 'MOBILE') return 'HOME_SERVICE';
    if (mode === 'WALK_IN' || mode === 'WALKIN') return 'WALK_IN';
    return '';
  }

  function getSelectedModeFromService(service) {
    // Website is walk-in only: mobile/home-service booking moved to the app.
    if (service && typeof service === 'object' && isServiceModeAvailable(service, 'WALK_IN')) return 'WALK_IN';
    return '';
  }

  function hasAnyMobileService() {
    // Website is walk-in only: mobile/home-service moved to the app.
    return false;
  }

  function hasAnyWalkInService() {
    return getSelectedServices().some(function (svc) {
      return getSelectedModeFromService(svc) === 'WALK_IN';
    });
  }

  function getBookingTypePresentation() {
    // Website is walk-in only: mobile/home-service moved to the app.
    return {
      text: 'Walk-In (Store)',
      badgeHtml: '<span class="btype-badge walkin">🏪 Walk-In (Store)</span>'
    };
  }

  function getServicePriceForType(service, type) {
    const targetType = type || getSelectedModeFromService(service) || bookingType;
    const walkIn = Number(service && service.walkInPrice);
    const home = Number(service && service.homeServicePrice);
    const hasWalk = (service && service.isWalkInAvailable !== false) && Number.isFinite(walkIn) && walkIn >= 0;
    const hasHome = (service && service.isHomeServiceAvailable !== false) && Number.isFinite(home) && home >= 0;

    if (targetType === 'WALK_IN') {
      if (hasWalk) return walkIn;
      if (hasHome) return home;
    } else {
      if (hasHome) return home;
      if (hasWalk) return walkIn;
    }

    const fallback = Number((service && (service.price || service.basePrice || service.amount)) || 0);
    return Number.isFinite(fallback) ? fallback : 0;
  }
  // ── Service add-ons (2026-10-24) ──────────────────────────────────
  // Optional add-ons under each selected service, at the add-on price for
  // the chosen branch. Nothing is ticked by default; the API checks and
  // prices them again when the booking is made.
  const ADDONS_STORAGE_KEY = 'selectedAddOns';
  let addOnOffers = {};   // main serviceId -> [{ id, name, price, standardPrice, duration }]
  const addOnOpen = {};   // main serviceId -> list expanded
  let selectedAddOns = (function () { // main serviceId -> [add-on serviceId]
    try {
      const stored = JSON.parse(sessionStorage.getItem(ADDONS_STORAGE_KEY) || 'null');
      return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    } catch (e) { return {}; }
  })();
  function saveSelectedAddOns() {
    try { sessionStorage.setItem(ADDONS_STORAGE_KEY, JSON.stringify(selectedAddOns)); } catch (e) { }
  }
  function getPickedAddOns(mainId) {
    const ids = selectedAddOns[mainId] || [];
    return (addOnOffers[mainId] || []).filter(function (a) { return ids.indexOf(a.id) >= 0; });
  }
  function getAllPickedAddOns() {
    const out = [];
    allSelectedServices.forEach(function (svc) {
      getPickedAddOns(svc.id).forEach(function (a) { out.push(Object.assign({ addOnOf: svc.id }, a)); });
    });
    return out;
  }
  /** Booking lines for the API: each main service, then its ticked add-ons. */
  function getBookingServiceLines(mode) {
    const lines = [];
    allSelectedServices.forEach(function (s) {
      const line = { serviceId: s.id };
      if (mode) line.serviceMode = mode;
      lines.push(line);
      getPickedAddOns(s.id).forEach(function (a) {
        const addOn = { serviceId: a.id, quantity: 1, addOnOf: s.id };
        if (mode) addOn.serviceMode = mode;
        lines.push(addOn);
      });
    });
    return lines;
  }
  async function loadAddOnOffers(branchId) {
    const ids = allSelectedServices.map(function (s) { return s.id; }).filter(Boolean);
    if (!ids.length) return;
    try {
      const res = await APIHelper.request(API_CONFIG.ENDPOINTS.SERVICES + '/add-on-options', {
        method: 'POST',
        body: JSON.stringify({ serviceIds: ids, mode: 'WALK_IN', branchId: branchId || undefined })
      });
      const data = getApiData(res) || {};
      const next = {};
      (data.byService || []).forEach(function (g) { next[g.serviceId] = g.addOns || []; });
      // Forget add-ons of services no longer selected.
      Object.keys(selectedAddOns).forEach(function (mainId) {
        if (ids.indexOf(mainId) < 0) delete selectedAddOns[mainId];
      });
      // Drop ticked add-ons this branch does not offer, and say so.
      const dropped = [];
      Object.keys(selectedAddOns).forEach(function (mainId) {
        const offered = (next[mainId] || []).map(function (a) { return a.id; });
        const before = selectedAddOns[mainId] || [];
        const kept = before.filter(function (id) { return offered.indexOf(id) >= 0; });
        if (kept.length < before.length) {
          before.filter(function (id) { return kept.indexOf(id) < 0; }).forEach(function (id) {
            const old = (addOnOffers[mainId] || []).find(function (a) { return a.id === id; });
            dropped.push(old ? old.name : 'An add-on');
          });
        }
        if (kept.length) selectedAddOns[mainId] = kept; else delete selectedAddOns[mainId];
      });
      addOnOffers = next;
      saveSelectedAddOns();
      if (dropped.length) showToast(dropped.join(', ') + (dropped.length > 1 ? ' are' : ' is') + ' not offered at this branch and was removed.', 'info', 5000);
    } catch (e) {
      // Add-ons are optional: without the list the booking still works.
    }
  }
  function renderAddOnPicker(svc) {
    const offers = addOnOffers[svc.id] || [];
    if (!offers.length) return '';
    const picked = getPickedAddOns(svc.id);
    // Shown open by default so customers see the suggestions (nothing ticked).
    const open = addOnOpen[svc.id] !== false;
    const label = picked.length
      ? 'Add-ons: ' + picked.map(function (a) { return escHtml(a.name); }).join(', ') + ' (+' + formatMoney(picked.reduce(function (s, a) { return s + Number(a.price || 0); }, 0)) + ')'
      : 'Suggested add-ons (' + offers.length + ', optional)';
    let html = '<div class="addon-picker">' +
      '<button type="button" class="addon-toggle" data-addon-toggle="' + escAttr(svc.id) + '" aria-expanded="' + open + '">' +
      (open ? '&#9662; ' : '&#9656; ') + label + '</button>';
    if (open) {
      html += '<div class="addon-list">' + offers.map(function (a) {
        const checked = picked.some(function (p) { return p.id === a.id; }) ? ' checked' : '';
        const was = Number(a.standardPrice) > Number(a.price) ? ' <s class="addon-was">' + formatMoney(a.standardPrice) + '</s>' : '';
        return '<label class="addon-option"><input type="checkbox" data-addon-main="' + escAttr(svc.id) + '" value="' + escAttr(a.id) + '"' + checked + '>' +
          '<span class="addon-name">' + escHtml(a.name) + '</span>' +
          '<span class="addon-meta">' + formatMoney(a.price) + was + (a.duration ? ' &middot; ' + a.duration + ' mins' : '') + '</span></label>';
      }).join('') + '<div class="addon-note">Optional. Added to this booking and paid together.</div></div>';
    }
    return html + '</div>';
  }
  function getAddOnsTotal() { return getAllPickedAddOns().reduce(function (s, a) { return s + Number(a.price || 0); }, 0); }
  function getAddOnsDuration() { return getAllPickedAddOns().reduce(function (s, a) { return s + Number(a.duration || 0); }, 0); }

  function getTotalPrice() { return allSelectedServices.reduce((s, x) => s + getServicePriceForType(x), 0) + getAddOnsTotal(); }
  function getTotalDuration() { return allSelectedServices.reduce((s, x) => s + x.duration, 0) + getAddOnsDuration(); }
  function getServiceNames() { return allSelectedServices.map(s => s.name).join(', ') || '-'; }
  function getDiscountedTotal() {
    const base = getTotalPrice();
    if (!discountInfo || !discountInfo.percentage) return base;
    return Math.round(base * (1 - discountInfo.percentage / 100));
  }

  // ── DOM refs ──────────────────────────────────────────────────────
  const serviceIdEl = document.getElementById('serviceId');
  const selectedServiceBox = document.getElementById('selectedServiceBox');
  const selectedServiceTitle = document.getElementById('selectedServiceTitle');
  const servicesListContainer = document.getElementById('servicesListContainer');
  const selectedServiceHelp = document.getElementById('selectedServiceHelp');

  const bookingDateEl = document.getElementById('bookingDate');
  const bookingTimeEl = document.getElementById('bookingTime');
  const savedAddressEl = document.getElementById('savedAddress');
  const addressSection = document.getElementById('addressSection');
  const branchSection = document.getElementById('branchSection');
  const visitBranchEl = document.getElementById('visitBranch');
  const notesEl = document.getElementById('notes');
  const addAddressWrap = document.getElementById('addAddressWrap');
  const saveAddressBtn = document.getElementById('saveAddressBtn');

  // Inline field validation
  const serviceFieldError = document.getElementById('serviceFieldError');
  const dateFieldError = document.getElementById('dateFieldError');
  const timeFieldError = document.getElementById('timeFieldError');
  const branchFieldError = document.getElementById('branchFieldError');

  function showFieldError(el, message) {
    if (!el) return;
    el.textContent = message || '';
    el.style.display = message ? '' : 'none';
  }

  function clearFieldErrors() {
    showFieldError(serviceFieldError, '');
    showFieldError(dateFieldError, '');
    showFieldError(timeFieldError, '');
    showFieldError(branchFieldError, '');
  }

  let branchesLoaded = false;
  async function ensureBranchesLoaded() {
    if (branchesLoaded || !visitBranchEl) return;
    branchesLoaded = true;
    try {
      const branches = await BookingAPI.getBranches();
      visitBranchEl.innerHTML = branches.length
        ? '<option value="">Select a branch…</option>' + branches.map(b => `<option value="${b.id}">${b.name}</option>`).join('')
        : '<option value="">No branches available</option>';
    } catch (e) {
      visitBranchEl.innerHTML = '<option value="">Failed to load branches</option>';
      branchesLoaded = false;
    }
  }

  // Booking-for
  const forSelfCard = document.getElementById('forSelfCard');
  const forGuestCard = document.getElementById('forGuestCard');
  const guestFieldsWrap = document.getElementById('guestFieldsWrap');
  const guestNameEl = document.getElementById('guestName');
  const guestPhoneEl = document.getElementById('guestPhone');
  const guestEmailEl = document.getElementById('guestEmail');

  // Booking type
  const homeServiceCard = document.getElementById('homeServiceCard');
  const walkInCard = document.getElementById('walkInCard');
  const bookingTypeGrid = homeServiceCard ? homeServiceCard.parentElement : (walkInCard ? walkInCard.parentElement : null);

  const newFullAddress = document.getElementById('newFullAddress');
  const newAddressSuggestions = document.getElementById('newAddressSuggestions');
  const bookingAddressMapEl = document.getElementById('bookingAddressMap');
  const bookingMapStatusEl = document.getElementById('bookingMapStatus');
  const newStreetAddress = document.getElementById('newStreetAddress');
  const newCity = document.getElementById('newCity');
  const newState = document.getElementById('newState');
  const newCountry = document.getElementById('newCountry');
  const newPlaceId = document.getElementById('newPlaceId');

  const nextStepBtn = document.getElementById('nextStep');
  const prevStepBtn = document.getElementById('prevStep');
  const stepActionsEl = document.querySelector('.step-actions');
  const stepPills = document.querySelectorAll('[data-step-pill]');
  const stepPanes = document.querySelectorAll('[data-step-pane]');

  const reviewContainer = document.getElementById('reviewContainer');
  const liveSummary = document.getElementById('liveSummary');
  const summaryTotal = document.getElementById('summaryTotal');

  const bookingPayModal = document.getElementById('bookingPayModal');
  const bookingPaidModal = document.getElementById('bookingPaidModal');
  const modalService = document.getElementById('modalService');
  const modalDateTime = document.getElementById('modalDateTime');
  const modalBookingType = document.getElementById('modalBookingType');
  const modalAddress = document.getElementById('modalAddress');
  const modalAddressRow = document.getElementById('modalAddressRow');
  const modalGuest = document.getElementById('modalGuest');
  const modalGuestRow = document.getElementById('modalGuestRow');
  const modalWalletRow = document.getElementById('modalWalletRow');
  const modalStatus = document.getElementById('modalStatus');
  const modalStatusRow = document.getElementById('modalStatusRow');
  const modalSubtext = document.getElementById('modalSubtext');
  const modalWalletBalance = document.getElementById('modalWalletBalance');
  const modalDebitAmount = document.getElementById('modalDebitAmount');
  const payLaterBtn = document.getElementById('payLaterBtn');
  const payWithPaystackBtn = document.getElementById('payWithPaystackBtn');
  const makePaymentBtn = document.getElementById('makePaymentBtn');
  const paidModalBookingId = document.getElementById('paidModalBookingId');
  const paidModalService = document.getElementById('paidModalService');
  const paidModalDateTime = document.getElementById('paidModalDateTime');
  const paidModalAmount = document.getElementById('paidModalAmount');

  // Set first serviceId on hidden input (sent to API)
  const firstService = getSelectedService();
  if (firstService) serviceIdEl.value = firstService.id;

  let step = 1;
  let pendingBookingPayload = null;
  // Set when the closing-hours prompt was answered "start today and complete
  // tomorrow" -- sent with the booking so staff can see it runs past closing.
  let continuesNextDay = false;
  let pendingBookingAmountDue = 0;
  // Server walk-in price for the pending booking ({ subtotal, discount, flashSale, total }):
  // what the payment must match (sale event flash sales are only known to the server).
  let pendingWalkInPrice = null;
  // Server price shown in the summary and review (see requestLiveServerPrice).
  let liveWalkInPrice = null; // { key, price }
  let liveWalkInPriceKey = '';
  let walletBalance = 0;
  let bookingPaymentReference = '';
  let bookingPaymentProvider = BOOKING_GATEWAY_PROVIDER;
  let bookingType = 'WALK_IN'; // Website is walk-in only: 'WALK_IN' | 'HOME_SERVICE' (app only)
  let bookingTypeCapabilities = { home: true, walk: true };
  let activeBranchId = '';
  let branchPricingToken = 0;
  let bookingForSelf = true;
  let mapsLoaderPromise = null;
  let bookingMapInstance = null;
  let bookingMapMarker = null;
  let bookingPinCoords = null; // { lat, lng } of the new address, rounded to 7 decimal places

  function setBookingPinCoords(pos) {
    const lat = pos ? Number(pos.lat) : NaN;
    const lng = pos ? Number(pos.lng) : NaN;
    bookingPinCoords = isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      ? { lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7 }
      : null;
  }
  let bookingMapGeocoder = null;
  let bookingAutocompleteService = null;
  let bookingPlacesService = null;
  let bookingPredictionDebounceTimer = null;
  const defaultMapCenter = { lat: 6.5244, lng: 3.3792 };

  function getBookingType() { return bookingType; }
  function getPaymentMethod() { return 'WALLET'; }
  function isBookingForSelf() { return bookingForSelf; }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj || {}, key);
  }

  function hasModePricingShape(service) {
    return Boolean(
      service && (
        hasOwn(service, 'walkInPrice') ||
        hasOwn(service, 'homeServicePrice') ||
        service.walkInPrice != null ||
        service.homeServicePrice != null
      )
    );
  }

  function isServiceModeAvailable(service, mode) {
    if (!service || typeof service !== 'object') return false;

    const fallbackPrice = Number(service.price != null ? service.price : (service.basePrice != null ? service.basePrice : service.amount));
    const hasFallbackPrice = Number.isFinite(fallbackPrice) && fallbackPrice >= 0;

    const walkPrice = Number(service.walkInPrice);
    const homePrice = Number(service.homeServicePrice);
    const hasWalkPrice = Number.isFinite(walkPrice) && walkPrice >= 0;
    const hasHomePrice = Number.isFinite(homePrice) && homePrice >= 0;

    const hasExplicitWalkFlag = typeof service.isWalkInAvailable === 'boolean';
    const hasExplicitHomeFlag = typeof service.isHomeServiceAvailable === 'boolean';
    const walkEnabled = hasExplicitWalkFlag ? service.isWalkInAvailable : true;
    const homeEnabled = hasExplicitHomeFlag ? service.isHomeServiceAvailable : true;
    const hasModePrices = hasModePricingShape(service);

    if (mode === 'WALK_IN') {
      if (!walkEnabled) return false;
      if (hasModePrices) return hasWalkPrice;
      return hasFallbackPrice;
    }

    if (!homeEnabled) return false;
    if (hasModePrices) return hasHomePrice;
    return hasFallbackPrice;
  }

  function getModeBlockers(mode) {
    return getSelectedServices().filter(function (svc) {
      return !isServiceModeAvailable(svc, mode);
    });
  }

  function computeBookingTypeCapabilities() {
    const services = getSelectedServices();
    if (!services.length) {
      return { home: true, walk: true };
    }

    return {
      home: services.some(function (svc) { return getSelectedModeFromService(svc) === 'HOME_SERVICE'; }),
      walk: services.some(function (svc) { return getSelectedModeFromService(svc) === 'WALK_IN'; })
    };
  }

  function setBookingTypeCardState(card, enabled) {
    if (!card) return;
    card.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    card.style.opacity = enabled ? '' : '0.75';
    card.style.cursor = enabled ? 'pointer' : 'not-allowed';
  }

  function updateBookingTypeHelper(message, tone) {
    const card = homeServiceCard || walkInCard;
    const field = card ? card.closest('.field.full') : null;
    if (!field) return;

    let helper = document.getElementById('bookingTypeHelper');
    if (!helper) {
      helper = document.createElement('div');
      helper.id = 'bookingTypeHelper';
      helper.className = 'helper-text';
      helper.style.marginTop = '8px';
      field.appendChild(helper);
    }

    helper.textContent = message || '';
    helper.style.color = tone === 'error' ? '#dc3545' : '';
  }

  function setBookingTypeLoadingState(isLoading) {
    if (!bookingTypeGrid) return;
    const field = bookingTypeGrid.closest('.field.full');
    if (!field) return;

    let loadingEl = document.getElementById('bookingTypeLoading');
    if (!loadingEl) {
      loadingEl = document.createElement('div');
      loadingEl.id = 'bookingTypeLoading';
      loadingEl.className = 'selected-service-loading booking-type-loading';
      loadingEl.innerHTML =
        '<svg class="selected-service-loading-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
        '<path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>' +
        '</svg>' +
        '<span>Loading available booking types</span>';
      bookingTypeGrid.insertAdjacentElement('afterend', loadingEl);
    }

    bookingTypeGrid.style.display = isLoading ? 'none' : '';
    loadingEl.style.display = isLoading ? 'inline-flex' : 'none';
    if (isLoading) {
      updateBookingTypeHelper('Please wait while we check which booking mode fits your selected services.', 'info');
    }
  }

  function applyBookingTypeAvailability() {
    // Website is walk-in only: mobile/home-service booking moved to the app.
    bookingTypeCapabilities = { home: false, walk: true };
    bookingType = 'WALK_IN';

    // Walk-in paid booking: no delivery address, branch required for pricing.
    if (addressSection) addressSection.classList.remove('visible');
    if (addAddressWrap) addAddressWrap.style.display = 'none';
    if (savedAddressEl) savedAddressEl.value = '';
    if (branchSection) branchSection.style.display = '';
    ensureBranchesLoaded();
  }

  // ── Utilities ─────────────────────────────────────────────────────
  function formatMoney(value) {
    return `₦${Number(value || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escAttr(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getSelectedBranchName() {
    if (!visitBranchEl || !visitBranchEl.value) return '';
    const option = visitBranchEl.options[visitBranchEl.selectedIndex];
    return option ? option.textContent.trim() : '';
  }

  function showToast(message, type = 'info', duration = 3000) {
    if (window.UIHelper && typeof window.UIHelper.showToast === 'function') {
      window.UIHelper.showToast(message, type, duration);
    }
  }

  function getApiData(payload) {
    if (!payload) return null;
    return payload.data && typeof payload.data === 'object' ? payload.data : payload;
  }

  function normalizeGatewayProvider(provider) {
    const candidate = String(provider || '').trim().toLowerCase();
    if (candidate === 'paystack') return 'paystack';
    return 'monnify';
  }

  function isFailedGatewayStatus(status) {
    const value = String(status || '').trim().toLowerCase();
    return value === 'failed' || value === 'error' || value === 'cancelled' || value === 'canceled' || value === 'abandoned';
  }

  function saveGatewayPendingState(payload) {
    try {
      window.sessionStorage.setItem(BOOKING_GATEWAY_STATE_KEY, JSON.stringify(payload));
    } catch (_) {
      // Ignore storage failures and continue with gateway flow.
    }
  }

  function readGatewayPendingState() {
    try {
      const raw = window.sessionStorage.getItem(BOOKING_GATEWAY_STATE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      if (parsed.createdAt && (Date.now() - Number(parsed.createdAt)) > (6 * 60 * 60 * 1000)) {
        clearGatewayPendingState();
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function clearGatewayPendingState() {
    try {
      window.sessionStorage.removeItem(BOOKING_GATEWAY_STATE_KEY);
    } catch (_) {
      // Ignore storage failures.
    }
  }

  function cleanGatewayCallbackQuery() {
    if (window.history && typeof window.history.replaceState === 'function') {
      const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  }

  function createBookingPaymentIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return 'bookpay-' + window.crypto.randomUUID();
    }
    return 'bookpay-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function createBookingIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return 'book-' + window.crypto.randomUUID();
    }
    return 'book-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  async function hydrateSelectedServicesPricing(branchId) {
    const services = getSelectedServices();
    if (!services.length) return;

    const tasks = services.map(async function (svc) {
      if (!svc || !svc.id) return;
      try {
        const query = new URLSearchParams({ bookingType: 'WALK_IN' });
        if (branchId) query.set('branchId', branchId);
        const res = await APIHelper.request(
          API_CONFIG.ENDPOINTS.SERVICES + '/' + encodeURIComponent(svc.id) + '?' + query.toString()
        );
        const data = getApiData(res) || {};
        // Found at this branch, so it is offered there.
        svc.unavailableAtBranch = '';
        if (data && typeof data === 'object') {
          // Branch overrides walk-in price; effectivePrice is the resolved branch value.
          const walkPrice = data.effectivePrice != null ? data.effectivePrice : data.walkInPrice;
          if (walkPrice != null && Number.isFinite(Number(walkPrice))) {
            svc.walkInPrice = Number(walkPrice);
          }
          if (data.isWalkInAvailable != null) svc.isWalkInAvailable = Boolean(data.isWalkInAvailable);
          if (data.duration != null && Number.isFinite(Number(data.duration))) svc.duration = Number(data.duration);
          svc.branchId = branchId || '';
        }
      } catch (e) {
        // 404 for a branch lookup = this branch does not offer the service
        // (the API would refuse the booking later with "not available at the
        // selected branch"). Other failures (network) keep the stored pricing.
        svc.unavailableAtBranch = (branchId && e && e.status === 404) ? branchId : '';
      }
    });

    await Promise.all(tasks);
  }

  /** Selected services the chosen branch does not offer (walk-in only; home service has no branch). */
  function getServicesUnavailableAtBranch() {
    const branchId = (visitBranchEl && visitBranchEl.value) || '';
    if (!branchId || hasAnyMobileService()) return [];
    return getSelectedServices().filter(function (svc) {
      return svc && svc.unavailableAtBranch === branchId;
    });
  }

  function branchUnavailableMessage(services) {
    const names = services.map(function (svc) { return '"' + (svc.name || 'This service') + '"'; });
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    const branchName = getSelectedBranchName() || 'this branch';
    return list + (names.length > 1 ? ' are' : ' is') + ' not available at ' + branchName +
      '. Please choose another branch, or go back and change your services.';
  }

  /** Shows (or clears) the "not offered at this branch" message under the branch picker. */
  function updateBranchAvailabilityError() {
    const missing = getServicesUnavailableAtBranch();
    showFieldError(branchFieldError, missing.length ? branchUnavailableMessage(missing) : '');
    return missing.length === 0;
  }

  /**
   * The API refused the booking because the branch does not offer a service
   * (e.g. the branch settings changed after the Schedule step): close the
   * payment window, go back to Schedule and say so under the branch picker.
   */
  function isBranchUnavailableError(message) {
    return /not available at the selected branch/i.test(String(message || ''));
  }

  function showBranchUnavailableFromApi(message) {
    if (typeof closePayModal === 'function') closePayModal();
    setStep(2);
    const missing = getServicesUnavailableAtBranch();
    const text = missing.length
      ? branchUnavailableMessage(missing)
      : String(message || '').replace(/selected branch/i, getSelectedBranchName() || 'the selected branch') +
        '. Please choose another branch, or go back and change your services.';
    showFieldError(branchFieldError, text);
    showToast(text, 'error', 6000);
    if (visitBranchEl) {
      visitBranchEl.focus();
      visitBranchEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // ── Step 1: Service display ───────────────────────────────────────
  function hydrateSelectedServiceUI() {
    const services = getSelectedServices();

    if (!services.length) {
      selectedServiceBox.classList.add('missing');
      selectedServiceTitle.textContent = 'No services selected';
      servicesListContainer.innerHTML = '';
      selectedServiceHelp.innerHTML =
        'Please return to <a href="services.html">Services</a> and select one or more services.';
      return;
    }

    selectedServiceBox.classList.remove('missing');
    const count = services.length;
    const totalPrice = getTotalPrice();
    const totalDuration = getTotalDuration();

    selectedServiceTitle.textContent =
      count === 1 ? services[0].name : `${count} Services Selected`;

    // Build service rows
    let html = '<div class="services-list">';
    services.forEach(svc => {
      const servicePrice = getServicePriceForType(svc);
      const selectedMode = getSelectedModeFromService(svc);
      const modeLabel = selectedMode === 'HOME_SERVICE'
        ? 'Mobile Service'
        : (selectedMode === 'WALK_IN' ? 'Walk-In (Store)' : 'Mode not selected');
      html += `
        <div class="service-list-row">
          <div class="service-list-main">
            <span class="service-list-name">${escHtml(svc.name)}</span>
            <span class="selected-service-chip service-list-mode">${modeLabel}</span>
            ${renderAddOnPicker(svc)}
          </div>
          <div class="service-list-badges">
            <span class="selected-service-chip">${formatMoney(servicePrice)}</span>
            <span class="selected-service-chip">${svc.duration} mins</span>
          </div>
        </div>`;
    });

    const addOnCount = getAllPickedAddOns().length;
    if (count > 1 || addOnCount) {
      html += `
        <div class="services-total-row">
          <span class="services-total-label">${count} service${count > 1 ? 's' : ''}${addOnCount ? ' + ' + addOnCount + ' add-on' + (addOnCount > 1 ? 's' : '') : ''} &middot; ${totalDuration} mins total</span>
          <span class="services-total-amount">${formatMoney(totalPrice)}</span>
        </div>`;
    }
    html += '</div>';

    servicesListContainer.innerHTML = html;
  }

  // Add-on picker clicks (the list is re-rendered on every change).
  if (servicesListContainer) {
    servicesListContainer.addEventListener('click', function (e) {
      const toggle = e.target.closest('[data-addon-toggle]');
      if (!toggle) return;
      const id = toggle.getAttribute('data-addon-toggle');
      addOnOpen[id] = addOnOpen[id] === false;
      hydrateSelectedServiceUI();
    });
    servicesListContainer.addEventListener('change', function (e) {
      const cb = e.target.closest('input[data-addon-main]');
      if (!cb) return;
      const mainId = cb.getAttribute('data-addon-main');
      const ids = (selectedAddOns[mainId] || []).filter(function (id) { return id !== cb.value; });
      if (cb.checked) ids.push(cb.value);
      if (ids.length) selectedAddOns[mainId] = ids; else delete selectedAddOns[mainId];
      saveSelectedAddOns();
      hydrateSelectedServiceUI();
      refreshSummary();
      if (step === 3) buildReview();
    });
  }

  // ── Address helper ────────────────────────────────────────────────
  function setBookingMapStatus(message, tone) {
    if (!bookingMapStatusEl) return;
    bookingMapStatusEl.textContent = message || '';
    bookingMapStatusEl.classList.remove('is-error', 'is-success');
    if (tone === 'error') bookingMapStatusEl.classList.add('is-error');
    if (tone === 'success') bookingMapStatusEl.classList.add('is-success');
  }

  function clearBookingAddressSuggestions() {
    if (!newAddressSuggestions) return;
    newAddressSuggestions.innerHTML = '';
    newAddressSuggestions.classList.remove('is-open');
  }

  function renderBookingAddressSuggestions(predictions) {
    if (!newAddressSuggestions) return;

    if (!Array.isArray(predictions) || !predictions.length) {
      clearBookingAddressSuggestions();
      return;
    }

    newAddressSuggestions.innerHTML = predictions.map(function (prediction) {
      const structured = prediction.structured_formatting || {};
      const main = structured.main_text || prediction.description || '';
      const sub = structured.secondary_text || '';

      return '' +
        '<button type="button" class="address-suggestion-item" ' +
        'data-place-id="' + escAttr(prediction.place_id || '') + '" ' +
        'data-description="' + escAttr(prediction.description || '') + '">' +
        '<div class="address-suggestion-main">' + escHtml(main) + '</div>' +
        (sub ? '<div class="address-suggestion-sub">' + escHtml(sub) + '</div>' : '') +
        '</button>';
    }).join('');

    newAddressSuggestions.classList.add('is-open');
  }

  function toLatLngLiteral(position) {
    if (!position) return null;
    if (typeof position.lat === 'function' && typeof position.lng === 'function') {
      return { lat: Number(position.lat()), lng: Number(position.lng()) };
    }
    if (typeof position.lat === 'number' && typeof position.lng === 'number') {
      return { lat: position.lat, lng: position.lng };
    }
    return null;
  }

  function pickAddressComponent(components, types) {
    if (!Array.isArray(components)) return '';
    for (let i = 0; i < components.length; i += 1) {
      const comp = components[i];
      if (!comp || !Array.isArray(comp.types)) continue;
      const matched = types.some(function (type) { return comp.types.indexOf(type) !== -1; });
      if (matched) return String(comp.long_name || comp.short_name || '').trim();
    }
    return '';
  }

  function parseAddressComponents(components) {
    const streetNumber = pickAddressComponent(components, ['street_number']);
    const route = pickAddressComponent(components, ['route']);
    return {
      streetAddress: [streetNumber, route].filter(Boolean).join(' ').trim(),
      city: pickAddressComponent(components, ['locality', 'postal_town', 'sublocality', 'sublocality_level_1']),
      state: pickAddressComponent(components, ['administrative_area_level_1']),
      country: pickAddressComponent(components, ['country']) || 'Nigeria'
    };
  }

  function syncOneTimeAddressFields(meta) {
    if (newStreetAddress) newStreetAddress.value = meta.streetAddress || '';
    if (newCity) newCity.value = meta.city || '';
    if (newState) newState.value = meta.state || '';
    if (newCountry) newCountry.value = meta.country || 'Nigeria';
    if (newPlaceId) newPlaceId.value = meta.placeId || '';
  }

  function applyBookingGeocodeResult(result, keepManualInput) {
    if (!result) return;

    const parsed = parseAddressComponents(result.address_components || []);
    const formattedAddress = String(result.formatted_address || '').trim();

    if (newFullAddress && (!keepManualInput || !newFullAddress.value.trim())) {
      newFullAddress.value = formattedAddress;
    }

    syncOneTimeAddressFields({
      placeId: String(result.place_id || '').trim(),
      streetAddress: parsed.streetAddress || formattedAddress,
      city: parsed.city,
      state: parsed.state,
      country: parsed.country || 'Nigeria'
    });

    setBookingPinCoords(toLatLngLiteral(result.geometry && result.geometry.location));
    if (result.geometry && result.geometry.location && bookingMapInstance && bookingMapMarker) {
      const latLng = toLatLngLiteral(result.geometry.location);
      if (latLng) {
        bookingMapMarker.setPosition(latLng);
        bookingMapInstance.panTo(latLng);
        bookingMapInstance.setZoom(16);
      }
    }
  }

  function getGoogleMapsPublicKey() {
    const key = API_CONFIG && API_CONFIG.MAPS ? API_CONFIG.MAPS.GOOGLE_PUBLIC_KEY : '';
    return String(key || '').trim();
  }

  function loadGoogleMapsScript() {
    if (window.google && window.google.maps && window.google.maps.places) {
      return Promise.resolve();
    }

    if (mapsLoaderPromise) return mapsLoaderPromise;

    mapsLoaderPromise = new Promise(function (resolve, reject) {
      const key = getGoogleMapsPublicKey();
      if (!key) {
        reject(new Error('Google Maps key is missing. Set window.__HAIRLUX_PUBLIC_CONFIG__.googleMapsKey before loading this page.'));
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&libraries=places&v=weekly';
      script.async = true;
      script.defer = true;
      script.setAttribute('data-maps-loader', 'hairlux-booking');
      script.onload = function () {
        if (window.google && window.google.maps && window.google.maps.places) {
          resolve();
          return;
        }
        reject(new Error('Google Maps loaded, but Places library is unavailable.'));
      };
      script.onerror = function () {
        reject(new Error('Unable to load Google Maps. Check key restrictions and billing setup.'));
      };
      document.head.appendChild(script);
    });

    return mapsLoaderPromise;
  }

  function geocodeBookingAddressText(addressText, keepManualInput) {
    return new Promise(function (resolve, reject) {
      if (!bookingMapGeocoder) {
        reject(new Error('Geocoder is not initialized yet.'));
        return;
      }

      bookingMapGeocoder.geocode({ address: addressText }, function (results, status) {
        if (status !== 'OK' || !results || !results.length) {
          reject(new Error('Could not locate this address on the map.'));
          return;
        }
        const topResult = results[0];
        applyBookingGeocodeResult(topResult, keepManualInput);
        resolve(topResult);
      });
    });
  }

  function reverseGeocodeBookingLatLng(latLng) {
    return new Promise(function (resolve, reject) {
      if (!bookingMapGeocoder) {
        reject(new Error('Geocoder is not initialized yet.'));
        return;
      }

      bookingMapGeocoder.geocode({ location: latLng }, function (results, status) {
        if (status !== 'OK' || !results || !results.length) {
          reject(new Error('Could not resolve this map position to an address.'));
          return;
        }
        const topResult = results[0];
        applyBookingGeocodeResult(topResult, false);
        resolve(topResult);
      });
    });
  }

  function requestBookingAddressPredictions(inputValue) {
    const query = String(inputValue || '').trim();
    if (!query || query.length < 3) {
      clearBookingAddressSuggestions();
      return;
    }

    if (!bookingAutocompleteService || !window.google || !window.google.maps || !window.google.maps.places) {
      clearBookingAddressSuggestions();
      return;
    }

    bookingAutocompleteService.getPlacePredictions({
      input: query,
      types: ['geocode']
    }, function (predictions, status) {
      if (status !== window.google.maps.places.PlacesServiceStatus.OK || !predictions || !predictions.length) {
        clearBookingAddressSuggestions();
        return;
      }
      renderBookingAddressSuggestions(predictions.slice(0, 6));
    });
  }

  function selectBookingAddressPrediction(placeId, fallbackDescription) {
    return new Promise(function (resolve, reject) {
      if (!bookingPlacesService) {
        reject(new Error('Places service is not initialized yet.'));
        return;
      }

      bookingPlacesService.getDetails({
        placeId: placeId,
        fields: ['address_components', 'formatted_address', 'geometry', 'place_id']
      }, function (place, status) {
        if (status !== window.google.maps.places.PlacesServiceStatus.OK || !place || !place.geometry || !place.geometry.location) {
          reject(new Error('Unable to load details for this address suggestion.'));
          return;
        }

        applyBookingGeocodeResult({
          place_id: place.place_id,
          formatted_address: place.formatted_address || fallbackDescription || '',
          address_components: place.address_components,
          geometry: place.geometry
        }, false);
        clearBookingAddressSuggestions();
        setBookingMapStatus('Address selected. You can drag the pin to refine it.', 'success');
        refreshSummary();
        resolve(place);
      });
    });
  }

  async function ensureBookingMapReady() {
    if (!bookingAddressMapEl) return;
    if (!bookingMapInstance) {
      await loadGoogleMapsScript();

      bookingMapGeocoder = new window.google.maps.Geocoder();
      bookingAutocompleteService = new window.google.maps.places.AutocompleteService();
      bookingPlacesService = new window.google.maps.places.PlacesService(document.createElement('div'));

      bookingMapInstance = new window.google.maps.Map(bookingAddressMapEl, {
        center: defaultMapCenter,
        zoom: 12,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false
      });

      bookingMapMarker = new window.google.maps.Marker({
        position: defaultMapCenter,
        map: bookingMapInstance,
        draggable: true
      });

      bookingMapMarker.addListener('dragend', function () {
        const position = bookingMapMarker.getPosition();
        const latLng = toLatLngLiteral(position);
        if (!latLng) return;
        reverseGeocodeBookingLatLng(latLng)
          .then(function () {
            setBookingPinCoords(latLng); // the pin is where the customer put it
            setBookingMapStatus('Pin moved. Address updated.', 'success');
            refreshSummary();
          })
          .catch(function (error) {
            setBookingMapStatus((error && error.message) || 'Could not resolve the map pin location.', 'error');
          });
      });

      bookingMapInstance.addListener('click', function (event) {
        if (!event || !event.latLng || !bookingMapMarker) return;
        bookingMapMarker.setPosition(event.latLng);
        const clicked = toLatLngLiteral(event.latLng);
        reverseGeocodeBookingLatLng(event.latLng)
          .then(function () {
            setBookingPinCoords(clicked);
            setBookingMapStatus('Address updated from map click.', 'success');
            refreshSummary();
          })
          .catch(function (error) {
            setBookingMapStatus((error && error.message) || 'Could not resolve the selected location.', 'error');
          });
      });

      setBookingMapStatus('Search an address to place your booking pin.', '');
    }

    if (window.google && window.google.maps && bookingMapInstance) {
      window.google.maps.event.trigger(bookingMapInstance, 'resize');
      const currentMarker = bookingMapMarker && bookingMapMarker.getPosition();
      bookingMapInstance.panTo(currentMarker || defaultMapCenter);
    }
  }

  function getOneTimeAddress() {
    if (savedAddressEl.value !== '__add_new__') return null;
    const fullAddress = (newFullAddress && newFullAddress.value ? newFullAddress.value : '').trim();
    if (!fullAddress) return null;

    return {
      id: '',
      label: 'One-time address',
      fullAddress: fullAddress,
      streetAddress: (newStreetAddress && newStreetAddress.value ? newStreetAddress.value : '').trim(),
      city: (newCity && newCity.value ? newCity.value : '').trim(),
      state: (newState && newState.value ? newState.value : '').trim(),
      country: (newCountry && newCountry.value ? newCountry.value : 'Nigeria').trim() || 'Nigeria',
      placeId: (newPlaceId && newPlaceId.value ? newPlaceId.value : '').trim(),
      isOneTime: true
    };
  }

  async function ensureOneTimeAddressMetadata() {
    if (!newFullAddress || !newFullAddress.value.trim()) return;
    if (bookingPinCoords) return;

    try {
      await ensureBookingMapReady();
      await geocodeBookingAddressText(newFullAddress.value.trim(), true);
    } catch (_) {
      // Continue with manual full address when geocoding is unavailable.
    }
  }

  function buildOneTimeAddressPayload() {
    const oneTime = getOneTimeAddress();
    if (!oneTime) return null;

    const components = {
      streetAddress: oneTime.streetAddress || undefined,
      city: oneTime.city || undefined,
      state: oneTime.state || undefined,
      country: oneTime.country || 'Nigeria'
    };

    Object.keys(components).forEach(function (key) {
      if (!components[key]) delete components[key];
    });

    return {
      label: 'New Address',
      fullAddress: oneTime.fullAddress,
      streetAddress: oneTime.streetAddress || undefined,
      city: oneTime.city || undefined,
      state: oneTime.state || undefined,
      country: oneTime.country || 'Nigeria',
      placeId: oneTime.placeId || undefined,
      latitude: bookingPinCoords ? bookingPinCoords.lat : undefined,
      longitude: bookingPinCoords ? bookingPinCoords.lng : undefined,
      addressComponents: Object.keys(components).length ? components : undefined,
      isDefault: false
    };
  }

  function upsertSavedAddressOption(address) {
    if (!address || !address.id) return;

    let option = null;
    for (let i = 0; i < savedAddressEl.options.length; i += 1) {
      if (savedAddressEl.options[i].value === address.id) {
        option = savedAddressEl.options[i];
        break;
      }
    }

    if (!option) {
      option = document.createElement('option');
      option.value = address.id;
      const addNewOption = savedAddressEl.querySelector('option[value="__add_new__"]');
      if (addNewOption) {
        savedAddressEl.insertBefore(option, addNewOption);
      } else {
        savedAddressEl.appendChild(option);
      }
    }

    option.textContent = address.label
      ? address.label + ': ' + (address.fullAddress || '')
      : (address.fullAddress || 'Saved address');
    option.dataset.label = address.label || '';
    option.dataset.fullAddress = address.fullAddress || '';
    option.dataset.streetAddress = address.streetAddress || '';
    option.dataset.city = address.city || '';
    option.dataset.state = address.state || '';
    option.dataset.country = address.country || 'Nigeria';
    option.dataset.placeId = address.placeId || '';
  }

  async function persistOneTimeAddress(opts) {
    const options = opts || {};
    const payload = buildOneTimeAddressPayload();
    if (!payload) {
      throw new Error('Please enter a valid address before saving.');
    }
    if (payload.latitude == null || payload.longitude == null) {
      throw new Error('We could not find that address on the map. Pick it from the suggestions, or tap the map to place the pin.');
    }

    const created = await BookingAPI.createAddress(payload);
    if (!created || !created.id) {
      throw new Error('Address was not saved correctly. Please try again.');
    }

    upsertSavedAddressOption(created);
    savedAddressEl.value = created.id;
    addAddressWrap.style.display = 'none';
    clearBookingAddressSuggestions();
    setBookingMapStatus('Address saved and selected for booking.', 'success');
    refreshSummary();

    if (!options.silentToast) {
      showToast('Address saved successfully.', 'success', 2200);
    }

    return created;
  }

  function getSelectedAddress() {
    const value = savedAddressEl.value;
    if (!value) return null;
    if (value === '__add_new__') return getOneTimeAddress();
    const option = savedAddressEl.options[savedAddressEl.selectedIndex];
    const fullAddress = option.dataset.fullAddress || option.textContent || '';
    return {
      id: value,
      label: option.dataset.label || '',
      fullAddress: fullAddress.trim(),
      streetAddress: (option.dataset.streetAddress || '').trim(),
      city: (option.dataset.city || '').trim(),
      state: (option.dataset.state || '').trim(),
      country: (option.dataset.country || 'Nigeria').trim(),
      placeId: (option.dataset.placeId || '').trim()
    };
  }

  // ── Server walk-in price (sale event flash sales) ──────────────────
  // The page only knows list prices and discount codes; a running flash sale
  // is known only to the server, so once a branch is picked the summary and
  // review show the server's price (POST /bookings/walk-in/price).
  function currentWalkInPriceRequest() {
    if (hasAnyMobileService() || !getSelectedServices().length) return null;
    const branchId = (visitBranchEl && visitBranchEl.value) || '';
    if (!branchId || !BookingAPI || typeof BookingAPI.getWalkInPrice !== 'function') return null;
    const req = {
      services: getBookingServiceLines('WALK_IN'),
      bookingType: 'WALK_IN',
      branchId: branchId,
      discountCode: discountInfo ? discountInfo.code : undefined
    };
    return { key: JSON.stringify(req), req: req };
  }
  /** The server price for the current selection, or null if not loaded yet. */
  function getLiveServerPrice() {
    const current = currentWalkInPriceRequest();
    return current && liveWalkInPrice && liveWalkInPrice.key === current.key ? liveWalkInPrice.price : null;
  }
  function requestLiveServerPrice() {
    const current = currentWalkInPriceRequest();
    if (!current || current.key === liveWalkInPriceKey) return;
    liveWalkInPriceKey = current.key;
    BookingAPI.getWalkInPrice(current.req).then(function (price) {
      if (liveWalkInPriceKey !== current.key || !price || !Number.isFinite(Number(price.total))) return;
      liveWalkInPrice = { key: current.key, price: price };
      refreshSummary();
      if (step === 3) buildReview();
    }).catch(function () { /* the list price stays; the pay step asks again */ });
  }
  /** "Black Friday · Half price (50% off)" or "Discount (10% off)" and the amount off, from a server price. */
  function serverPriceOffLine(price) {
    if (!price) return null;
    if (price.flashSale) {
      const f = price.flashSale;
      return { label: `${escHtml(f.eventName || 'Flash sale')}${f.label ? ' · ' + escHtml(f.label) : ''} (${Number(f.percent)}% off)`, amount: Number(f.amount) };
    }
    if (price.discount) return { label: `Discount (${Number(price.discount.percentage)}% off)`, amount: Number(price.discount.amount) };
    return null;
  }

  function refreshSummary() {
    requestLiveServerPrice();
    const serverPrice = getLiveServerPrice();
    const serverOff = serverPriceOffLine(serverPrice);
    const services = getSelectedServices();
    const address = getSelectedAddress();
    const addOnCount = getAllPickedAddOns().length;
    const serviceLabel = (services.length > 1
      ? `${services.length} services`
      : (services[0] ? services[0].name : '-')) + (addOnCount ? ` + ${addOnCount} add-on${addOnCount > 1 ? 's' : ''}` : '');
    const bookingPresentation = getBookingTypePresentation();
    const needsAddress = hasAnyMobileService();
    const branchName = getSelectedBranchName();
    const locationLabel = needsAddress ? 'Address' : 'Branch';
    const addrLabel = needsAddress
      ? (address ? escHtml(address.fullAddress || address.streetAddress || '-') : '-')
      : (escHtml(branchName) || 'At the salon');
    const guestLabel = bookingForSelf
      ? 'Myself'
      : ((guestNameEl && guestNameEl.value.trim()) || 'Guest');

    liveSummary.innerHTML = `
      <div class="summary-row"><span>Service(s)</span><span>${escHtml(serviceLabel)}</span></div>
      <div class="summary-row"><span>Booking For</span><span>${escHtml(guestLabel)}</span></div>
      <div class="summary-row"><span>Type</span><span>${escHtml(bookingPresentation.text)}</span></div>
      <div class="summary-row"><span>Date</span><span>${bookingDateEl.value || '-'}</span></div>
      <div class="summary-row"><span>Time</span><span>${bookingTimeEl.value || '-'}</span></div>
      <div class="summary-row"><span>${locationLabel}</span><span>${addrLabel}</span></div>
      <div class="summary-row"><span>Payment</span><span>👛 Wallet</span></div>
      ${serverPrice
        ? (serverOff ? `<div class="summary-row" style="color:#1f7a3f;"><span>${serverOff.label}</span><span>&minus;${formatMoney(serverOff.amount)}</span></div>` : '')
        : (discountInfo ? `<div class="summary-row" style="color:#1f7a3f;"><span>Discount (${discountInfo.percentage}% off)</span><span>&minus;${formatMoney(getTotalPrice() - getDiscountedTotal())}</span></div>` : '')}
    `;
    summaryTotal.textContent = formatMoney(serverPrice ? Number(serverPrice.total) : getDiscountedTotal());

    // Indicate the total reflects the selected branch's walk-in prices.
    const priceNoteEl = document.getElementById('summaryPriceNote');
    if (priceNoteEl) {
      priceNoteEl.textContent = branchName
        ? `Walk-in prices for ${branchName}`
        : 'Select a branch to see its walk-in prices';
    }
  }

  function showSummaryTotalLoading() {
    if (!summaryTotal) return;
    summaryTotal.innerHTML =
      '<span class="summary-total-loading">' +
      '<svg class="summary-total-spinner" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">' +
      '<path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>' +
      '</svg><span>Calculating…</span></span>';
  }

  // ── Step 3: Review ────────────────────────────────────────────────
  function buildReview() {
    const reviewServerPrice = getLiveServerPrice();
    const reviewServerOff = serverPriceOffLine(reviewServerPrice);
    const services = getSelectedServices();
    const address = getSelectedAddress();
    const totalPrice = getTotalPrice();
    const totalDuration = getTotalDuration();
    const needsAddress = hasAnyMobileService();
    const bookingPresentation = getBookingTypePresentation();
    const gName = guestNameEl && guestNameEl.value.trim();
    const gPhone = guestPhoneEl && guestPhoneEl.value.trim();

    // Services block
    const svcIcon = `<svg viewBox="0 0 16 16"><path d="M8 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"/><path d="M2 14c0-3.3 2.7-6 6-6s6 2.7 6 6"/></svg>`;
    let svcRows = services.map(svc => `
      <div class="review-svc-item">
        <div class="review-svc-left">
          <span class="review-svc-dot"></span>
          <span class="review-svc-name">${escHtml(svc.name)}</span>
        </div>
        <div class="review-svc-right">
          <span class="review-svc-price">${formatMoney(getServicePriceForType(svc))}</span>
          <span class="review-svc-duration">${svc.duration} mins</span>
        </div>
      </div>` + getPickedAddOns(svc.id).map(a => `
      <div class="review-svc-item review-svc-addon">
        <div class="review-svc-left">
          <span class="review-svc-name">+ ${escHtml(a.name)} <span class="addon-badge">add-on</span></span>
        </div>
        <div class="review-svc-right">
          <span class="review-svc-price">${formatMoney(a.price)}</span>
          <span class="review-svc-duration">${a.duration || 0} mins</span>
        </div>
      </div>`).join('')).join('');

    const reviewAddOns = getAllPickedAddOns().length;
    const svcFooter = services.length > 1 || reviewAddOns ? `
      <div class="review-svc-footer">
        <span class="review-svc-footer-meta">${services.length} service${services.length > 1 ? 's' : ''}${reviewAddOns ? ' + ' + reviewAddOns + ' add-on' + (reviewAddOns > 1 ? 's' : '') : ''} &middot; ${totalDuration} mins total</span>
        <span class="review-svc-footer-total">${formatMoney(totalPrice)}</span>
      </div>` : '';

    // Details block
    const detailIcon = `<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2"/><line x1="5" y1="6" x2="11" y2="6"/><line x1="5" y1="9" x2="11" y2="9"/><line x1="5" y1="12" x2="8" y2="12"/></svg>`;
    const notesVal = notesEl.value.trim();
    const addrVal = needsAddress
      ? (address ? escHtml(address.fullAddress || address.streetAddress || '-') : '-')
      : '<span class="btype-badge walkin">🏪 ' + escHtml(getSelectedBranchName() || 'Walk-In at salon') + '</span>';
    const btBadge = bookingPresentation.badgeHtml;
    const gEmail = guestEmailEl ? guestEmailEl.value.trim() : '';
    const guestVal = bookingForSelf
      ? 'Myself'
      : (gName ? `${escHtml(gName)}${gPhone ? ' &middot; ' + escHtml(gPhone) : ''}${gEmail ? '<br><span style="font-size:11px;color:var(--muted);font-weight:400;">' + escHtml(gEmail) + '</span>' : ''}` : '-');
    const payBadge = 'Wallet';

    reviewContainer.innerHTML = `
      <div class="review-block">
        <div class="review-block-label">${svcIcon} Selected Services</div>
        ${svcRows}
        ${svcFooter}
      </div>

      <div class="review-block">
        <div class="review-block-label">${detailIcon} Appointment Details</div>
        <div class="review-detail-row">
          <span class="review-detail-label">Booking For</span>
          <span class="review-detail-value">${guestVal}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label">Type</span>
          <span class="review-detail-value">${btBadge}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label">Date</span>
          <span class="review-detail-value">${bookingDateEl.value || '-'}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label">Time</span>
          <span class="review-detail-value">${bookingTimeEl.value || '-'}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label">${needsAddress ? 'Address' : 'Location'}</span>
          <span class="review-detail-value">${addrVal}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label">Payment</span>
          <span class="review-detail-value">${payBadge}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label">Notes</span>
          <span class="review-detail-value">${notesVal ? escHtml(notesVal) : '<span style="color:var(--muted);font-weight:400">None</span>'}</span>
        </div>
      </div>

      ${reviewServerPrice ? (reviewServerOff ? `
      <div class="review-block" style="padding-top:0;border-top:none;">
        <div class="review-detail-row">
          <span class="review-detail-label">Subtotal</span>
          <span class="review-detail-value">${formatMoney(Number(reviewServerPrice.subtotal))}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label" style="color:#1f7a3f;">${reviewServerOff.label}</span>
          <span class="review-detail-value" style="color:#1f7a3f;">&minus;${formatMoney(reviewServerOff.amount)}</span>
        </div>
      </div>` : '') : discountInfo ? `
      <div class="review-block" style="padding-top:0;border-top:none;">
        <div class="review-detail-row">
          <span class="review-detail-label">Subtotal</span>
          <span class="review-detail-value">${formatMoney(totalPrice)}</span>
        </div>
        <div class="review-detail-row">
          <span class="review-detail-label" style="color:#1f7a3f;">Discount (${discountInfo.percentage}%)</span>
          <span class="review-detail-value" style="color:#1f7a3f;">&minus;${formatMoney(Math.round(totalPrice * discountInfo.percentage / 100))}</span>
        </div>
      </div>` : ''}
      <div class="summary-total">
        <span>Estimated Total</span>
        <span>${formatMoney(reviewServerPrice ? Number(reviewServerPrice.total) : (discountInfo ? Math.round(totalPrice * (1 - discountInfo.percentage / 100)) : totalPrice))}</span>
      </div>

    `;
  }

  // ── Stepper ───────────────────────────────────────────────────────
  function setStep(newStep) {
    step = newStep;
    clearFieldErrors();
    stepPills.forEach(pill => {
      pill.classList.toggle('active', Number(pill.dataset.stepPill) === step);
    });
    stepPanes.forEach(pane => {
      pane.classList.toggle('active', Number(pane.dataset.stepPane) === step);
    });
    prevStepBtn.classList.toggle('hidden', step === 1);
    stepActionsEl.classList.toggle('single-action', step === 1);

    const nextBtnLabel = nextStepBtn.querySelector('div');
    if (nextBtnLabel) {
      nextBtnLabel.textContent = step === 3 ? 'Create Booking' : 'Continue';
    }

    if (step === 3) {
      const agreeCheckbox = document.getElementById('agreeTerms');
      const isAgreed = agreeCheckbox && agreeCheckbox.checked;
      nextStepBtn.style.pointerEvents = isAgreed ? 'auto' : 'none';
      nextStepBtn.style.opacity = isAgreed ? '1' : '0.5';
      buildReview();
    } else {
      nextStepBtn.style.pointerEvents = 'auto';
      nextStepBtn.style.opacity = '1';
    }

    // Back on Schedule with a branch already picked: re-show any "not offered here" message.
    if (step === 2) updateBranchAvailabilityError();
  }

  function validateStep(currentStep) {
    if (currentStep === 1) {
      const hasServices = getSelectedServices().length > 0;
      const hasValidMode = getSelectedServices().every(function (svc) {
        return Boolean(getSelectedModeFromService(svc)) || isServiceModeAvailable(svc, 'HOME_SERVICE') || isServiceModeAvailable(svc, 'WALK_IN');
      });
      return hasServices && hasValidMode;
    }
    if (currentStep === 2) {
      const dateTimeOk = Boolean(bookingDateEl.value && bookingTimeEl.value);
      const addrOk = !hasAnyMobileService() || Boolean(getSelectedAddress());
      const branchOk = hasAnyMobileService() || Boolean(visitBranchEl && visitBranchEl.value);
      const servicesOfferedAtBranch = getServicesUnavailableAtBranch().length === 0;
      return dateTimeOk && addrOk && branchOk && servicesOfferedAtBranch;
    }
    return true;
  }

  function setButtonState(button, loadingText, isLoading) {
    if (!button) return;
    const label = button.querySelector('div');
    if (!button.dataset.originalLabel && label) {
      button.dataset.originalLabel = label.textContent.trim();
    }
    if (isLoading) {
      button.style.pointerEvents = 'none';
      button.style.opacity = '0.75';
      if (label) label.textContent = loadingText;
    } else {
      button.style.pointerEvents = '';
      button.style.opacity = '';
      if (label) label.textContent = button.dataset.originalLabel || label.textContent;
    }
  }

  function closePayModal() {
    bookingPayModal.classList.remove('show');
    document.body.style.overflow = '';
  }

  function openPayModal() {
    bookingPayModal.classList.add('show');
    document.body.style.overflow = 'hidden';
  }

  function openPaidModal() {
    bookingPayModal.classList.remove('show');
    bookingPaidModal.classList.add('show');
  }

  // The booking is already saved and the form state cleared, so closing the
  // confirmation takes the customer back to the dashboard instead of the
  // half-filled form (avoids an accidental duplicate booking).
  function closePaidModal() {
    bookingPaidModal.classList.remove('show');
    document.body.style.overflow = '';
    window.location.href = 'index.html';
  }

  var paidModalCloseBtn = document.getElementById('paidModalClose');
  if (paidModalCloseBtn) paidModalCloseBtn.addEventListener('click', closePaidModal);
  bookingPaidModal.addEventListener('click', function (e) {
    if (e.target === bookingPaidModal) closePaidModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && bookingPaidModal.classList.contains('show')) closePaidModal();
  });

  // ── Availability slots ────────────────────────────────────────────
  const timeHelperText = document.getElementById('timeHelperText');

  function formatTime12h(h, m) {
    var period = h >= 12 ? 'PM' : 'AM';
    var displayH = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return displayH + ':' + String(m).padStart(2, '0') + ' ' + period;
  }

  function resetDateTimeFields() {
    bookingDateEl.value = '';
    bookingTimeEl.innerHTML = '<option value="">pick a date first</option>';
    bookingTimeEl.disabled = false;
    timeHelperText.textContent = '';
    timeHelperText.style.color = '';
    refreshSummary();
  }

  function defaultBookingDateToToday() {
    if (!bookingDateEl || bookingDateEl.value) return;
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    bookingDateEl.value = `${y}-${m}-${d}`;
  }

  async function loadAvailableSlots(date) {
    bookingTimeEl.innerHTML = '<option value="">Loading available slots\u2026</option>';
    bookingTimeEl.disabled = true;
    timeHelperText.textContent = '';
    timeHelperText.style.color = '';

    try {
      // Fetch business hours and exceptions in parallel (both public endpoints)
      var results = await Promise.all([
        APIHelper.request(API_CONFIG.ENDPOINTS.BOOKINGS_BUSINESS_HOURS),
        APIHelper.request(API_CONFIG.ENDPOINTS.BOOKINGS_BUSINESS_EXCEPTIONS),
        // Minimum notice (admin setting); 2 hours if it cannot be read.
        APIHelper.request(API_CONFIG.ENDPOINTS.BOOKINGS_SETTINGS).catch(function () { return null; })
      ]);
      var businessHours = (results[0] && results[0].data) || [];
      var exceptions = (results[1] && results[1].data) || [];
      var noticeHours = results[2] && results[2].data && typeof results[2].data.minNoticeHours === 'number'
        ? results[2].data.minNoticeHours : 2;

      // Parse date parts to avoid UTC-offset issues
      var parts = date.split('-').map(Number);
      var yr = parts[0], mo = parts[1], dy = parts[2];
      var selectedDate = new Date(yr, mo - 1, dy);
      var dayOfWeek = selectedDate.getDay(); // 0=Sun, 1=Mon … 6=Sat

      // Check for a date-specific exception. Branch-specific wins over
      // company-wide for the same date (matching the same rule already
      // enforced server-side at submit time): if no branch has been
      // selected yet, only a company-wide exception can be detected here;
      // a branch-specific one only becomes visible once a branch is
      // actually picked (see the visitBranchEl change handler below).
      var selectedBranchId = (visitBranchEl && visitBranchEl.value) || '';
      var branchException = null;
      var companyException = null;
      for (var i = 0; i < exceptions.length; i++) {
        var ex = exceptions[i];
        var exd = new Date(ex.date);
        if (exd.getUTCFullYear() === yr && exd.getUTCMonth() === mo - 1 && exd.getUTCDate() === dy) {
          if (selectedBranchId && ex.branchId === selectedBranchId) branchException = ex;
          else if (!ex.branchId) companyException = ex;
        }
      }
      var dateException = branchException || companyException;

      var openTime, closeTime;

      if (dateException) {
        if (dateException.isClosed) {
          var reason = dateException.reason || 'Holiday';
          bookingTimeEl.innerHTML = '<option value="">Closed: ' + reason + '</option>';
          timeHelperText.textContent = 'No appointments available on this date.';
          timeHelperText.style.color = '#dc3545';
          return;
        }
        // Exception with custom hours
        openTime = dateException.openTime;
        closeTime = dateException.closeTime;
      } else {
        // Regular weekly hours
        var dayConfig = null;
        for (var j = 0; j < businessHours.length; j++) {
          if (businessHours[j].dayOfWeek === dayOfWeek) { dayConfig = businessHours[j]; break; }
        }
        if (!dayConfig || !dayConfig.isOpen) {
          bookingTimeEl.innerHTML = '<option value="">Closed on this day</option>';
          timeHelperText.textContent = 'We are not open on this day of the week.';
          timeHelperText.style.color = '#dc3545';
          return;
        }
        openTime = dayConfig.openTime;
        closeTime = dayConfig.closeTime;
      }

      // Generate 30-minute slots, filtering out anything sooner than the
      // minimum notice (admin setting, Settings > Business Hours)
      var now = new Date();
      var minTime = new Date(now.getTime() + noticeHours * 60 * 60 * 1000);

      var openParts = openTime.split(':').map(Number);
      var closeParts = closeTime.split(':').map(Number);
      var openMins = openParts[0] * 60 + (openParts[1] || 0);
      var closeMins = closeParts[0] * 60 + (closeParts[1] || 0);

      // Defensive: some close times are stored as 12-hour values (e.g. "7:50"
      // meaning 7:50 PM). When close is "before" open, treat it as PM so the
      // day still produces slots instead of silently yielding zero.
      if (closeMins < openMins) closeMins += 12 * 60;
      if (closeMins <= openMins) {
        bookingTimeEl.innerHTML = '<option value="">No available slots for this date</option>';
        timeHelperText.textContent = 'We have no available slots on this date. Please try another day.';
        timeHelperText.style.color = '#888';
        return;
      }

      var slots = [];
      for (var mins = openMins; mins < closeMins; mins += 30) {
        var sh = Math.floor(mins / 60);
        var sm = mins % 60;
        var slotDate = new Date(yr, mo - 1, dy, sh, sm, 0, 0);
        if (slotDate <= minTime) continue; // must be at least the minimum notice ahead
        slots.push({ h: sh, m: sm });
      }

      if (slots.length === 0) {
        bookingTimeEl.innerHTML = '<option value="">No available slots for this date</option>';
        timeHelperText.textContent = noticeHours > 0
          ? 'All slots for this date are too soon: bookings need at least ' + noticeHours + ' hour' + (noticeHours === 1 ? '' : 's') + ' notice. Please pick a later date or another day.'
          : 'All slots for this date have passed. Please pick a later date or another day.';
        timeHelperText.style.color = '#888';
      } else {
        bookingTimeEl.innerHTML = '<option value="">select a time</option>';
        slots.forEach(function (slot) {
          var opt = document.createElement('option');
          opt.value = String(slot.h).padStart(2, '0') + ':' + String(slot.m).padStart(2, '0');
          opt.textContent = formatTime12h(slot.h, slot.m);
          bookingTimeEl.appendChild(opt);
        });
        timeHelperText.textContent = slots.length + ' slot' + (slots.length !== 1 ? 's' : '') + ' available';
        timeHelperText.style.color = '';
      }
    } catch (err) {
      bookingTimeEl.innerHTML = '<option value="">Failed to load slots</option>';
      timeHelperText.textContent = (err && err.message) || 'Could not load availability. Try again.';
      timeHelperText.style.color = '#dc3545';
    } finally {
      bookingTimeEl.disabled = false;
      refreshSummary();
    }
  }

  // ── API calls (via BookingAPI helper) ────────────────────────────
  function getAmountDueForPendingBooking() {
    const fallback = getDiscountedTotal();
    const amount = Number(pendingBookingAmountDue || fallback || 0);
    return Number.isFinite(amount) && amount >= 0 ? amount : 0;
  }

  function getGatewayShortfallAmount(totalAmount) {
    const total = Number(totalAmount || getAmountDueForPendingBooking() || 0);
    const balance = Number(walletBalance || 0);
    const normalizedTotal = Number.isFinite(total) && total > 0 ? total : 0;
    const normalizedBalance = Number.isFinite(balance) && balance > 0 ? balance : 0;
    const shortfall = Math.max(normalizedTotal - normalizedBalance, 0);
    return Math.max(1, Math.ceil(shortfall));
  }

  function buildGatewayBookingPayload() {
    const source = pendingBookingPayload || {};
    const bookingPayload = {
      services: Array.isArray(source.services) ? source.services : [],
      date: source.date,
      time: source.time,
      bookingType: source.bookingType,
      branchId: source.branchId,
      addressId: source.addressId,
      guestName: source.guestName,
      guestPhone: source.guestPhone,
      guestEmail: source.guestEmail,
      discountCode: source.discountCode,
      continuesNextDay: source.continuesNextDay
    };

    Object.keys(bookingPayload).forEach(function (key) {
      if (bookingPayload[key] == null || bookingPayload[key] === '') {
        delete bookingPayload[key];
      }
    });

    return bookingPayload;
  }

  function showBookingSuccessModal(result, fallbackAmount) {
    const booking = (result && result.booking) || {};
    const reservationCode = (result && result.reservationCode) || booking.reservationCode || booking.id || '-';
    const bookingDate = (booking.bookingDate || bookingDateEl.value || '').split('T')[0];
    const bookingTime = booking.bookingTime || bookingTimeEl.value || '-';
    const amountPaid = Number(
      (result && result.totalAmount) ||
      booking.totalAmount ||
      fallbackAmount ||
      getAmountDueForPendingBooking() ||
      getTotalPrice()
    );

    paidModalBookingId.textContent = reservationCode;
    // Booked by the customer here, so it always gets a scannable barcode,
    // plus a "Download PDF" button. Details are captured now, before the
    // booking form is cleared below.
    let pdfLocation = '';
    try {
      const addr = hasAnyMobileService() ? getSelectedAddress() : null;
      pdfLocation = addr ? (addr.fullAddress || addr.streetAddress || '') : getSelectedBranchName();
    } catch (e) { pdfLocation = ''; }
    const pdfDetails = {
      services: getServiceNames(),
      date: bookingDate,
      time: bookingTime,
      bookingType: getBookingTypePresentation().text,
      locationLabel: hasAnyMobileService() ? 'Address' : 'Branch',
      location: pdfLocation,
      amount: formatMoney(amountPaid),
      status: 'Confirmed',
      guestName: (!bookingForSelf && guestNameEl && guestNameEl.value.trim()) || ''
    };
    if (window.HairluxBarcode) HairluxBarcode.render(document.getElementById('paidModalBarcode'), reservationCode, pdfDetails);
    paidModalService.textContent = getServiceNames();
    paidModalDateTime.textContent = `${bookingDate} at ${bookingTime}`;
    paidModalAmount.textContent = formatMoney(amountPaid);
    openPaidModal();

    sessionStorage.removeItem('selectedServices');
    sessionStorage.removeItem(ADDONS_STORAGE_KEY);
    clearGatewayPendingState();
    pendingBookingPayload = null;
    pendingBookingAmountDue = 0;
    pendingWalkInPrice = null;
    bookingPaymentReference = '';
  }

  function updateConfirmModalUI() {
    const baseTotal = getTotalPrice();
    const total = getAmountDueForPendingBooking();
    const shortfall = getGatewayShortfallAmount(total);
    const needsAddress = hasAnyMobileService();
    const bookingPresentation = getBookingTypePresentation();
    const addr = getSelectedAddress();
    const gName = guestNameEl && guestNameEl.value.trim();
    const gPhone = guestPhoneEl && guestPhoneEl.value.trim();
    const gEmail = guestEmailEl && guestEmailEl.value.trim();

    modalService.textContent = getServiceNames();
    modalDateTime.textContent = `${bookingDateEl.value || '-'} at ${bookingTimeEl.value || '-'}`;
    modalDebitAmount.textContent = formatMoney(total);

    // Show discount row if applied
    let discountRow = document.getElementById('modalDiscountRow');
    const flash = pendingWalkInPrice && pendingWalkInPrice.flashSale;
    const serverDiscount = pendingWalkInPrice && pendingWalkInPrice.discount;
    if (flash || serverDiscount) {
      // Server price: a flash sale replaces a discount code (whichever takes more off).
      if (!discountRow) {
        discountRow = document.createElement('div');
        discountRow.id = 'modalDiscountRow';
        discountRow.className = 'booking-modal-row';
        const amountDueRow = modalDebitAmount.closest('.booking-modal-row');
        amountDueRow.parentNode.insertBefore(discountRow, amountDueRow);
      }
      const label = flash
        ? `${escHtml(flash.eventName || 'Flash sale')}${flash.label ? ' · ' + escHtml(flash.label) : ''} (${Number(flash.percent)}% off)`
        : `Discount (${Number(serverDiscount.percentage)}% off)`;
      const off = flash ? Number(flash.amount) : Number(serverDiscount.amount);
      discountRow.innerHTML = `<span>${label}</span><span style="color:#1f7a3f;">&minus;${formatMoney(off)}</span>`;
      discountRow.style.display = '';
      if (flash && discountInfo) {
        showToast(`The ${flash.percent}% flash sale takes more off than your code, so the flash sale is used.`, 'info');
      }
    } else if (discountInfo) {
      if (!discountRow) {
        discountRow = document.createElement('div');
        discountRow.id = 'modalDiscountRow';
        discountRow.className = 'booking-modal-row';
        // Insert before Amount Due row
        const amountDueRow = modalDebitAmount.closest('.booking-modal-row');
        amountDueRow.parentNode.insertBefore(discountRow, amountDueRow);
      }
      discountRow.innerHTML = `<span>Discount (${discountInfo.percentage}% off)</span><span style="color:#1f7a3f;">&minus;${formatMoney(baseTotal - total)}</span>`;
      discountRow.style.display = '';
    } else if (discountRow) {
      discountRow.style.display = 'none';
    }

    // Booking type
    modalBookingType.innerHTML = bookingPresentation.badgeHtml;

    // Address row
    if (needsAddress) {
      modalAddressRow.style.display = '';
      modalAddress.textContent = addr ? (addr.fullAddress || addr.streetAddress || '-') : '-';
    } else {
      modalAddressRow.style.display = 'none';
    }

    // Guest row
    if (!bookingForSelf && gName) {
      modalGuestRow.style.display = '';
      modalGuest.textContent = gName + (gPhone ? ` · ${gPhone}` : '') + (gEmail ? ` · ${gEmail}` : '');
    } else {
      modalGuestRow.style.display = 'none';
    }

    // WALLET: check balance
    const lowBalance = walletBalance < total;
    modalSubtext.textContent = 'Your wallet will be charged immediately upon confirmation.';
    modalWalletRow.style.display = '';
    modalStatusRow.style.display = '';
    modalWalletBalance.textContent = formatMoney(walletBalance);

    const makePaymentLabel = makePaymentBtn && makePaymentBtn.querySelector('div');
    if (lowBalance) {
      modalSubtext.textContent = `Wallet contributes ${formatMoney(walletBalance)}. Complete the ${formatMoney(shortfall)} shortfall via Monnify and we will finalize your booking automatically.`;
      modalStatus.textContent = `Wallet balance is low: pay ${formatMoney(shortfall)} shortfall via Monnify.`;
      modalStatus.style.color = '#dc3545';
      if (makePaymentLabel) {
        makePaymentLabel.textContent = 'Pay with Monnify';
        makePaymentBtn.dataset.originalLabel = 'Pay with Monnify';
      }
      makePaymentBtn.style.pointerEvents = '';
      makePaymentBtn.style.opacity = '';
      if (payLaterBtn) payLaterBtn.style.display = 'none';
      if (payWithPaystackBtn) payWithPaystackBtn.style.display = 'none';
    } else {
      modalSubtext.textContent = 'Your wallet will be charged immediately upon confirmation.';
      modalStatus.textContent = 'Balance sufficient: ready to book.';
      modalStatus.style.color = '#1f7a3f';
      if (makePaymentLabel) {
        makePaymentLabel.textContent = 'Confirm & Book';
        makePaymentBtn.dataset.originalLabel = 'Confirm & Book';
      }
      makePaymentBtn.style.pointerEvents = '';
      makePaymentBtn.style.opacity = '';
      if (payLaterBtn) payLaterBtn.style.display = 'none';
      if (payWithPaystackBtn) payWithPaystackBtn.style.display = 'none';
    }

  }

  // Show confirmation modal BEFORE calling the API
  async function prepareConfirmModal() {
    let address = getSelectedAddress();
    const bType = hasAnyMobileService() ? 'HOME_SERVICE' : 'WALK_IN';
    const bMethod = getPaymentMethod();
    // Guest details only count when booking for someone else (a name typed
    // before switching back to "Myself" is ignored).
    const forGuest = !bookingForSelf;
    const gName = forGuest && guestNameEl ? guestNameEl.value.trim() : '';
    const gPhone = forGuest && guestPhoneEl ? guestPhoneEl.value.trim() : '';
    const gEmail = forGuest && guestEmailEl ? guestEmailEl.value.trim() : '';
    if (forGuest) {
      if (!gName) {
        if (guestNameEl) guestNameEl.focus();
        throw new Error('Enter the name of the person you are booking for.');
      }
      // The guest's email is optional; when given it must be a real address.
      if (gEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gEmail)) {
        if (guestEmailEl) guestEmailEl.focus();
        throw new Error('Enter a valid email address for the person you are booking for.');
      }
    }

    if (hasAnyMobileService()) {
      if (!address) {
        throw new Error('Please provide a delivery address before continuing.');
      }

      if (!address.id) {
        await ensureOneTimeAddressMetadata();
        address = await persistOneTimeAddress({ silentToast: true });
      }

      if (!address || !address.id) {
        throw new Error('Address must be saved before booking. Please try again.');
      }
    }

    const payload = {
      services: getBookingServiceLines(bType),
      date: bookingDateEl.value,
      time: bookingTimeEl.value,
      bookingType: bType,
      branchId: (visitBranchEl && visitBranchEl.value) || undefined,
      guestName: gName || undefined,
      guestPhone: gPhone || undefined,
      guestEmail: gEmail || undefined,
      paymentMethod: bMethod,
      notes: notesEl.value.trim() || undefined,
      discountCode: discountInfo ? discountInfo.code : undefined,
      continuesNextDay: continuesNextDay || undefined,
      idempotencyKey: createBookingIdempotencyKey()
    };

    if (hasAnyMobileService() && address && address.id) {
      payload.addressId = address.id;
    }

    pendingBookingPayload = payload;
    pendingBookingAmountDue = getDiscountedTotal();
    pendingWalkInPrice = null;
    if (bType === 'WALK_IN' && BookingAPI && typeof BookingAPI.getWalkInPrice === 'function') {
      // The server's price includes a running flash sale (e.g. 50% off), which
      // the page cannot work out; the card payment must match it exactly.
      try {
        const price = await BookingAPI.getWalkInPrice({
          services: payload.services,
          bookingType: bType,
          branchId: payload.branchId,
          discountCode: payload.discountCode
        });
        if (price && Number.isFinite(Number(price.total))) {
          pendingWalkInPrice = price;
          pendingBookingAmountDue = Number(price.total);
        }
      } catch (err) {
        throw new Error((err && err.message) || 'Could not get the price for this booking. Please try again.');
      }
    }
    bookingPaymentReference = '';
    bookingPaymentProvider = BOOKING_GATEWAY_PROVIDER;

    // Only fetch wallet balance when paying with WALLET
    walletBalance = bMethod === 'WALLET' ? await BookingAPI.getWalletBalance() : 0;
    updateConfirmModalUI();
    openPayModal();
  }

  async function submitBookingRequest() {
    const result = await BookingAPI.create(pendingBookingPayload);
    showBookingSuccessModal(result, getAmountDueForPendingBooking());
  }

  async function startGatewayCheckoutForBooking(amountDue, provider) {
    const total = Number(amountDue || getAmountDueForPendingBooking() || 0);
    const paymentAmount = getGatewayShortfallAmount(total);
    const providerToUse = normalizeGatewayProvider(provider || BOOKING_GATEWAY_PROVIDER);
    const triggerBtn = providerToUse === 'paystack' ? payWithPaystackBtn : makePaymentBtn;

    if (!BookingAPI || typeof BookingAPI.initializeBookingPayment !== 'function') {
      showToast('Booking payment is currently unavailable. Please try again later.', 'error');
      return false;
    }

    setButtonState(triggerBtn, 'Redirecting…', true);
    try {
      const idempotencyKey = createBookingPaymentIdempotencyKey();
      const initResult = await BookingAPI.initializeBookingPayment({
        bookingPayload: buildGatewayBookingPayload(),
        amount: paymentAmount,
        provider: providerToUse,
        idempotencyKey: idempotencyKey
      });

      bookingPaymentReference = initResult.bookingPaymentReference || '';
      bookingPaymentProvider = normalizeGatewayProvider(initResult.provider || providerToUse);

      saveGatewayPendingState({
        bookingPaymentReference: bookingPaymentReference,
        provider: bookingPaymentProvider,
        amountDue: total,
        shortfallAmount: paymentAmount,
        serviceNames: getServiceNames(),
        bookingDate: bookingDateEl.value || '',
        bookingTime: bookingTimeEl.value || '',
        idempotencyKey: idempotencyKey,
        createdAt: Date.now()
      });

      window.location.href = initResult.checkoutUrl || initResult.paymentUrl;
      return true;
    } catch (error) {
      const providerName = providerToUse === 'paystack' ? 'Paystack' : 'Monnify';
      const msg = (error && error.message) || `Could not start ${providerName} checkout. Please try again.`;
      if (isBranchUnavailableError(msg)) {
        showBranchUnavailableFromApi(msg);
        return false;
      }
      showToast(msg, 'error');
      updateConfirmModalUI();
      return false;
    } finally {
      setButtonState(triggerBtn, 'Redirecting…', false);
    }
  }

  async function finalizeGatewayBookingAfterReturn() {
    const pendingState = readGatewayPendingState();
    const query = new URLSearchParams(window.location.search);
    const status = (
      query.get('status') ||
      query.get('paymentStatus') ||
      query.get('payment_status') ||
      query.get('transactionStatus') ||
      ''
    ).toLowerCase();
    const paymentReference =
      query.get('bookingPaymentReference') ||
      query.get('booking_payment_reference') ||
      query.get('paymentReference') ||
      query.get('reference') ||
      query.get('trxref') ||
      (pendingState && pendingState.bookingPaymentReference) ||
      '';
    const provider = normalizeGatewayProvider(
      query.get('provider') ||
      query.get('paymentProvider') ||
      (pendingState && pendingState.provider) ||
      BOOKING_GATEWAY_PROVIDER
    );

    const hasCallbackSignal = Boolean(
      pendingState ||
      paymentReference ||
      status ||
      query.get('paymentStatus') ||
      query.get('payment_status')
    );

    if (!hasCallbackSignal) return;

    if (status && isFailedGatewayStatus(status)) {
      cleanGatewayCallbackQuery();
      clearGatewayPendingState();
      showToast('Payment was not completed. Please try again.', 'info');
      return;
    }

    cleanGatewayCallbackQuery();

    if (!paymentReference) {
      clearGatewayPendingState();
      showToast('Booking payment reference is missing. Please contact support.', 'error');
      return;
    }

    bookingPaymentReference = paymentReference;
    bookingPaymentProvider = normalizeGatewayProvider((pendingState && pendingState.provider) || provider);
    pendingBookingAmountDue = Number((pendingState && pendingState.amountDue) || pendingBookingAmountDue || 0);

    let verifiedResult = null;
    try {
      verifiedResult = await BookingAPI.verifyBookingPayment(bookingPaymentReference, bookingPaymentProvider);
    } catch (verifyError) {
      try {
        const statusResult = await BookingAPI.getBookingPaymentStatus(bookingPaymentReference);
        const paymentStatus = String(statusResult.status || '').toUpperCase();

        if (paymentStatus === 'COMPLETED' && statusResult.booking && statusResult.booking.id) {
          verifiedResult = {
            booking: statusResult.booking,
            reservationCode: statusResult.reservationCode || (statusResult.booking && statusResult.booking.reservationCode) || '',
            totalAmount: Number((statusResult.booking && statusResult.booking.totalAmount) || statusResult.amount || 0),
            message: 'Booking payment verified and booking created.'
          };
        } else if (paymentStatus === 'PENDING') {
          showToast('Payment is still pending. Please wait a moment and try again.', 'info', 4200);
          return;
        } else if (paymentStatus === 'FAILED') {
          clearGatewayPendingState();
          showToast('Payment failed. Please start again.', 'error');
          return;
        } else {
          throw verifyError;
        }
      } catch (statusError) {
        const msg = (verifyError && verifyError.message) || (statusError && statusError.message) || 'Could not verify booking payment.';
        showToast(msg, 'error', 5000);
        return;
      }
    }

    if (!verifiedResult || !verifiedResult.booking || !verifiedResult.booking.id) {
      showToast('Payment verified but booking details were not returned. Please contact support.', 'error', 5000);
      return;
    }

    showToast((verifiedResult && verifiedResult.message) || 'Payment successful. Booking confirmed.', 'success', 1800);
    showBookingSuccessModal(verifiedResult, getAmountDueForPendingBooking());
  }

  // Called when user clicks "Confirm & Book" / "Reserve Slot" in the modal
  async function createAndPayBooking() {
    if (!pendingBookingPayload) {
      showToast('Missing booking details. Please try again.', 'error');
      return;
    }
    const total = getAmountDueForPendingBooking();
    if (walletBalance < total) {
      await startGatewayCheckoutForBooking(total);
      return;
    }

    setButtonState(makePaymentBtn, 'Booking…', true);
    try {
      await submitBookingRequest();
    } catch (error) {
      const msg = (error && error.message) || 'Booking failed. Please try again.';
      if (/insufficient balance/i.test(msg)) {
        try {
          walletBalance = await BookingAPI.getWalletBalance();
        } catch (_) {
          // Keep previous balance when refresh fails.
        }
        await startGatewayCheckoutForBooking(total);
        return;
      }
      if (isBranchUnavailableError(msg)) {
        showBranchUnavailableFromApi(msg);
        return;
      }
      showToast(msg, 'error');
    } finally {
      setButtonState(makePaymentBtn, 'Booking…', false);
    }
  }

  // ── Discount code ─────────────────────────────────────────────────
  var discountInfo = null; // { id, code, name, percentage } or null

  async function validateDiscount() {
    const codeInput = document.getElementById('discountCodeInput');
    const statusEl = document.getElementById('discountStatus');
    const badgeEl = document.getElementById('discountBadge');
    const badgeCodeEl = document.getElementById('discountBadgeCode');
    const badgeText = document.getElementById('discountBadgeText');
    const inputRow = document.getElementById('discountInputRow');
    const applyBtn = document.getElementById('applyDiscountBtn');
    const code = codeInput.value.trim().toUpperCase();

    if (!code) {
      statusEl.textContent = 'Please enter a discount code.';
      statusEl.className = 'discount-status error';
      return;
    }
    setButtonState(applyBtn, 'Checking\u2026', true);
    statusEl.textContent = '';
    statusEl.className = 'discount-status';

    try {
      const res = await APIHelper.request(
        API_CONFIG.ENDPOINTS.DISCOUNTS_VALIDATE + '/' + encodeURIComponent(code)
      );
      const data = (res && res.data) || {};
      discountInfo = {
        id: data.id || '',
        code: data.code || code,
        name: data.name || '',
        percentage: Number(data.percentage) || 0
      };
      badgeCodeEl.textContent = discountInfo.code;
      badgeText.textContent = discountInfo.name
        ? discountInfo.name + ': ' + discountInfo.percentage + '% off'
        : discountInfo.percentage + '% off';
      badgeEl.style.display = '';
      inputRow.style.display = 'none';
      statusEl.textContent = '';
      statusEl.className = 'discount-status';
      buildReview();
      refreshSummary();
    } catch (err) {
      discountInfo = null;
      if (err && err.status === 401) {
        statusEl.textContent = 'The code cannot be used as it is yours (influencers cannot use their code).';
      } else {
        statusEl.textContent = (err && err.message) || 'Invalid or expired discount code.';
      }
      statusEl.className = 'discount-status error';
    } finally {
      setButtonState(applyBtn, '', false);
    }
  }

  function removeDiscount() {
    discountInfo = null;
    document.getElementById('discountCodeInput').value = '';
    document.getElementById('discountBadge').style.display = 'none';
    document.getElementById('discountInputRow').style.display = '';
    document.getElementById('discountStatus').textContent = '';
    document.getElementById('discountStatus').className = 'discount-status';
    buildReview();
    refreshSummary();
  }

  function resetDiscountToggle() {
    const toggle = document.getElementById('discountToggle');
    if (toggle && toggle.checked) {
      toggle.checked = false;
      document.getElementById('discountBody').style.display = 'none';
      removeDiscount();
    }
  }

  // ── Event listeners ───────────────────────────────────────────────

  // ── Option card toggling ──────────────────────────────────────────
  function selectOptionCard(cards, selected) {
    cards.forEach(c => {
      if (!c) return;
      c.classList.toggle('selected', c === selected);
      c.setAttribute('aria-pressed', String(c === selected));
    });
  }

  // Booking-for cards (Self / Guest)
  [forSelfCard, forGuestCard].forEach(card => {
    if (!card) return;
    card.addEventListener('click', function () {
      bookingForSelf = this === forSelfCard;
      selectOptionCard([forSelfCard, forGuestCard], this);
      if (guestFieldsWrap) guestFieldsWrap.classList.toggle('visible', !bookingForSelf);
      refreshSummary();
    });
  });

  // Booking-type cards (Mobile Serivice / Walk-In)
  [homeServiceCard, walkInCard].forEach(card => {
    if (!card) return;
    card.addEventListener('click', function () {
      const nextType = this === homeServiceCard ? 'HOME_SERVICE' : 'WALK_IN';
      const canChoose = bookingTypeCapabilities.home && bookingTypeCapabilities.walk;
      if (!canChoose) return;
      if (nextType === 'HOME_SERVICE' && !bookingTypeCapabilities.home) return;
      if (nextType === 'WALK_IN' && !bookingTypeCapabilities.walk) return;

      bookingType = nextType;
      selectOptionCard([homeServiceCard, walkInCard], this);
      const isHome = bookingType === 'HOME_SERVICE';
      if (addressSection) addressSection.classList.toggle('visible', isHome);
      if (!isHome) {
        addAddressWrap.style.display = 'none';
        savedAddressEl.value = '';
      }
      hydrateSelectedServiceUI();
      refreshSummary();
    });
  });

  // Keyboard support for all option cards
  document.querySelectorAll('.option-card').forEach(card => {
    card.setAttribute('tabindex', '0');
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.click(); }
    });
  });

  savedAddressEl.addEventListener('change', function () {
    const isOneTimeAddress = this.value === '__add_new__';
    addAddressWrap.style.display = isOneTimeAddress ? 'block' : 'none';
    if (isOneTimeAddress) {
      ensureBookingMapReady().catch(function (error) {
        setBookingMapStatus((error && error.message) || 'Unable to load Google Maps.', 'error');
      });
    }
    if (!isOneTimeAddress) clearBookingAddressSuggestions();
    refreshSummary();
  });

  // Branch change: walk-in prices may vary per branch, so re-resolve pricing.
  // Also re-check availability: a branch-specific closure/exception can
  // only be detected once we actually know which branch was picked, since
  // loadAvailableSlots runs once on page load (defaulting to today) well
  // before any branch selection happens.
  if (visitBranchEl) {
    visitBranchEl.addEventListener('change', async function () {
      const token = ++branchPricingToken;
      activeBranchId = this.value || '';
      showFieldError(branchFieldError, '');

      if (activeBranchId) {
        showSummaryTotalLoading();
        try {
          await hydrateSelectedServicesPricing(activeBranchId);
        } catch (_) {
          // Keep current pricing if the branch-scoped lookup fails.
        }
      }
      // Add-on prices and availability are per branch too.
      await loadAddOnOffers(activeBranchId);
      if (token !== branchPricingToken) return;

      hydrateSelectedServiceUI();
      refreshSummary();
      if (step === 3) buildReview();
      // Tell the customer straight away if this branch does not offer a selected service.
      if (!updateBranchAvailabilityError()) {
        showToast(branchUnavailableMessage(getServicesUnavailableAtBranch()), 'error', 6000);
      } else {
        showToast(
          activeBranchId
            ? 'Prices updated for the selected branch.'
            : 'Showing standard prices.',
          'info',
          2200
        );
      }

      if (bookingDateEl && bookingDateEl.value) {
        loadAvailableSlots(bookingDateEl.value);
      }
    });
  }

  saveAddressBtn.addEventListener('click', async function (e) {
    e.preventDefault();
    if (!newFullAddress.value.trim()) {
      showToast('Please enter the full address.', 'error');
      return;
    }

    setButtonState(saveAddressBtn, 'Saving\u2026', true);
    try {
      await ensureOneTimeAddressMetadata();
      await persistOneTimeAddress();
    } catch (err) {
      const msg = (err && err.message) || 'Could not save this address. Please try again.';
      setBookingMapStatus(msg, 'error');
      showToast(msg, 'error');
    } finally {
      setButtonState(saveAddressBtn, 'Saving\u2026', false);
    }
  });

  if (newFullAddress) {
    newFullAddress.addEventListener('focus', function () {
      if (savedAddressEl.value === '__add_new__') {
        ensureBookingMapReady().then(function () {
          requestBookingAddressPredictions(newFullAddress.value);
        }).catch(function () {
          // Map initialization error is shown elsewhere.
        });
      }
    });

    newFullAddress.addEventListener('input', function () {
      setBookingPinCoords(null);
      syncOneTimeAddressFields({
        placeId: '',
        streetAddress: '',
        city: '',
        state: '',
        country: (newCountry && newCountry.value ? newCountry.value : 'Nigeria') || 'Nigeria'
      });

      if (bookingPredictionDebounceTimer) {
        window.clearTimeout(bookingPredictionDebounceTimer);
      }

      bookingPredictionDebounceTimer = window.setTimeout(function () {
        requestBookingAddressPredictions(newFullAddress.value);
      }, 250);

      refreshSummary();
    });

    newFullAddress.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') event.preventDefault();
    });
  }

  if (newAddressSuggestions) {
    newAddressSuggestions.addEventListener('click', function (event) {
      const target = event.target.closest('.address-suggestion-item');
      if (!target) return;

      event.preventDefault();
      const placeId = target.getAttribute('data-place-id') || '';
      const description = target.getAttribute('data-description') || '';
      if (!placeId) return;

      ensureBookingMapReady()
        .then(function () { return selectBookingAddressPrediction(placeId, description); })
        .catch(function (error) {
          const msg = (error && error.message) || 'Unable to apply this suggestion.';
          setBookingMapStatus(msg, 'error');
          showToast(msg, 'error');
        });
    });
  }

  document.addEventListener('click', function (event) {
    if (!newAddressSuggestions || !newFullAddress) return;
    if (newAddressSuggestions.contains(event.target) || event.target === newFullAddress) return;
    clearBookingAddressSuggestions();
  });

  // Date change: fetch available slots then refresh summary
  bookingDateEl.addEventListener('change', function () {
    showFieldError(dateFieldError, '');
    if (this.value) {
      loadAvailableSlots(this.value);
    } else {
      bookingTimeEl.innerHTML = '<option value="">pick a date first</option>';
      bookingTimeEl.disabled = false;
      timeHelperText.textContent = '';
    }
    refreshSummary();
  });

  [bookingTimeEl, notesEl].forEach(el => {
    el.addEventListener('change', function () {
      showFieldError(timeFieldError, '');
      refreshSummary();
    });
    el.addEventListener('input', refreshSummary);
  });

  nextStepBtn.addEventListener('click', async function (e) {
    e.preventDefault();
    if (!validateStep(step)) {
      clearFieldErrors();
      if (step === 1) {
        showFieldError(serviceFieldError, getSelectedServices().length ? '' : 'Please select at least one service before continuing.');
      } else if (step === 2) {
        showFieldError(dateFieldError, bookingDateEl.value ? '' : 'Please choose a date.');
        showFieldError(timeFieldError, bookingTimeEl.value ? '' : 'Please choose a time.');
        if (visitBranchEl && visitBranchEl.value) {
          const missing = getServicesUnavailableAtBranch();
          if (missing.length) {
            const msg = branchUnavailableMessage(missing);
            showFieldError(branchFieldError, msg);
            showToast(msg, 'error', 6000);
            return;
          }
        } else {
          showFieldError(branchFieldError, 'Please choose a branch.');
        }
      }
      showToast('Please complete all required fields before continuing.', 'error');
      return;
    }
    clearFieldErrors();
    if (step === 2) {
      // Closing hours: start + the services' estimated completion time past the
      // branch's closing time -> blocking prompt (reschedule, or start today and
      // complete tomorrow). Re-checked every time step 2 is left.
      continuesNextDay = false;
      nextStepBtn.style.pointerEvents = 'none';
      nextStepBtn.style.opacity = '0.75';
      let closing;
      try {
        closing = await ClosingTimeGuard.check({
          branchId: (visitBranchEl && visitBranchEl.value) || undefined,
          date: bookingDateEl.value,
          time: bookingTimeEl.value,
          services: getBookingServiceLines()
        });
      } finally {
        nextStepBtn.style.pointerEvents = '';
        nextStepBtn.style.opacity = '';
      }
      if (closing.action === 'reschedule') {
        if (closing.date) {
          bookingDateEl.value = closing.date;
          await loadAvailableSlots(closing.date);
          refreshSummary();
        }
        showFieldError(timeFieldError, closing.date
          ? 'We moved your booking to ' + new Date(closing.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) + ': please choose a start time.'
          : 'Please choose another date and time.');
        bookingTimeEl.focus();
        return;
      }
      continuesNextDay = !!closing.continuesNextDay;
    }
    if (step < 3) { setStep(step + 1); return; }
    setButtonState(nextStepBtn, 'Loading…', true);
    try {
      await prepareConfirmModal();
    } catch (error) {
      showToast((error && error.message) || 'Could not load wallet balance. Please try again.', 'error');
    } finally {
      setButtonState(nextStepBtn, 'Loading…', false);
    }
  });

  prevStepBtn.addEventListener('click', function (e) {
    e.preventDefault();
    if (step > 1) {
      // Going back from step 3: untoggle discount
      if (step === 3) {
        resetDiscountToggle();
      }
      // Going back from step 2: clear date + time fields
      if (step === 2) {
        resetDateTimeFields();
      }
      setStep(step - 1);
    }
  });

  document.getElementById('applyDiscountBtn').addEventListener('click', function (e) {
    e.preventDefault();
    validateDiscount();
  });

  document.getElementById('discountCodeInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); validateDiscount(); }
  });

  document.getElementById('removeDiscountBtn').addEventListener('click', function (e) {
    e.preventDefault();
    removeDiscount();
  });

  document.getElementById('discountToggle').addEventListener('change', function () {
    document.getElementById('discountBody').style.display = this.checked ? 'block' : 'none';
    if (!this.checked) removeDiscount();
  });

  makePaymentBtn.addEventListener('click', function (e) {
    e.preventDefault();
    createAndPayBooking();
  });

  if (payWithPaystackBtn) {
    payWithPaystackBtn.addEventListener('click', function (e) {
      e.preventDefault();
      startGatewayCheckoutForBooking(getAmountDueForPendingBooking(), 'paystack');
    });
  }

  bookingPayModal.addEventListener('click', function (event) {
    if (event.target === bookingPayModal) closePayModal();
  });

  // ── Address loader ──────────────────────────────────────────────
  async function loadAddresses() {
    savedAddressEl.innerHTML = '<option value="">Loading addresses\u2026</option>';
    try {
      const addresses = await BookingAPI.getAddresses();
      savedAddressEl.innerHTML = '<option value="">select an address</option>';
      addresses.forEach(function (addr) {
        const opt = document.createElement('option');
        opt.value = addr.id;
        opt.textContent = addr.label
          ? addr.label + ': ' + addr.fullAddress
          : addr.fullAddress;
        opt.dataset.label = addr.label || '';
        opt.dataset.fullAddress = addr.fullAddress || '';
        opt.dataset.streetAddress = addr.streetAddress || '';
        opt.dataset.city = addr.city || '';
        opt.dataset.state = addr.state || '';
        opt.dataset.country = addr.country || 'Nigeria';
        opt.dataset.placeId = addr.placeId || '';
        savedAddressEl.appendChild(opt);
      });
      const addOpt = document.createElement('option');
      addOpt.value = '__add_new__';
      addOpt.textContent = '+ Add new address';
      savedAddressEl.appendChild(addOpt);
      const defaultAddr = addresses.find(function (a) { return a.isDefault; });
      if (defaultAddr) savedAddressEl.value = defaultAddr.id;
      refreshSummary();
    } catch (err) {
      savedAddressEl.innerHTML = '<option value="">Failed to load addresses</option>';
      const addOpt = document.createElement('option');
      addOpt.value = '__add_new__';
      addOpt.textContent = '+ Add new address';
      savedAddressEl.appendChild(addOpt);
    }
  }

  // ── Terms Logic ──────────────────────────────────────────────────
  const agreeCheckbox = document.getElementById('agreeTerms');
  const termsLink = document.getElementById('termsLink');
  const termsModal = document.getElementById('termsModal');
  const closeTermsBtn = document.getElementById('closeTermsModal');

  if (agreeCheckbox) {
    agreeCheckbox.checked = false;
    agreeCheckbox.addEventListener('change', function () {
      if (step === 3) {
        nextStepBtn.style.pointerEvents = this.checked ? 'auto' : 'none';
        nextStepBtn.style.opacity = this.checked ? '1' : '0.5';
      }
    });
  }

  if (termsLink && termsModal) {
    termsLink.addEventListener('click', function (e) {
      e.preventDefault();
      termsModal.classList.add('show');
    });
    termsModal.addEventListener('click', function (e) {
      if (e.target === termsModal) termsModal.classList.remove('show');
    });
  }

  if (closeTermsBtn && termsModal) {
    closeTermsBtn.addEventListener('click', function (e) {
      e.preventDefault();
      termsModal.classList.remove('show');
    });
  }

  // ── Init ──────────────────────────────────────────────────────────
  (async function initBookingPage() {
    const shouldShowBookingTypeLoading = getSelectedServices().length > 0;
    if (shouldShowBookingTypeLoading) setBookingTypeLoadingState(true);
    try {
      await hydrateSelectedServicesPricing();
      await loadAddOnOffers();
    } finally {
      if (shouldShowBookingTypeLoading) setBookingTypeLoadingState(false);
    }
    applyBookingTypeAvailability();
    hydrateSelectedServiceUI();
    refreshSummary();
    setStep(1);

    // Default to today and pre-fetch its availability so the time dropdown
    // is ready without requiring a manual date selection first.
    defaultBookingDateToToday();
    if (bookingDateEl && bookingDateEl.value) {
      loadAvailableSlots(bookingDateEl.value);
    }

    await loadAddresses();
    await finalizeGatewayBookingAfterReturn();
  })();
})();

/* ==========================================================================
   Waypoint Maps — accounts, live bus tracking & driver dashboard
   - Account chip (Sign in / signed-in user)
   - Passenger view: live list of running buses + live markers on the map
   - Driver view: bus plate number setup, start/end travel, GPS sharing
   Works on top of assets/js/backend.js (Firebase, Node API or browser-local demo
   store) and the small bridge exposed by assets/js/app.js.
   ========================================================================== */

(() => {
  'use strict';

  const Backend = window.WaypointBackend;
  const bridge = window.WaypointMapBridge;
  const geo = bridge && bridge.geo;
  if (!Backend || !bridge || !geo) return;

  const map = bridge.map;
  const layers = bridge.layers;
  const showToast = bridge.showToast;

  const createHeadingTracker = typeof bridge.createHeadingTracker === 'function'
    ? bridge.createHeadingTracker
    : function () {
        return {
          reset() {},
          update() { return { moving: false, heading: null }; }
        };
      };
  const setMarkerDirection = typeof bridge.setMarkerDirection === 'function'
    ? bridge.setMarkerDirection
    : function () {};

  const $ = (selector, root = document) => root.querySelector(selector);

  const PLATE_RE = /^[A-Z0-9][A-Z0-9 -]{2,13}[A-Z0-9]$/;
  const THROTTLE_MS = 2000;
  const HEARTBEAT_MS = 8000;

  const els = {
    accountSignin: $('#account-signin'),
    accountChip: $('#account-chip'),
    accountName: $('#account-name'),
    accountRoleLabel: $('#account-role-label'),
    busesBtn: $('#buses-btn'),
    busesBadge: $('#buses-badge'),
    panel: $('#tracking-panel'),
    panelIconUse: $('#tracking-icon-use'),
    panelTitle: $('#tracking-title'),
    panelSubtitle: $('#tracking-subtitle'),
    panelClose: $('#tracking-close'),
    passengerView: $('#passenger-view'),
    driverView: $('#driver-view'),
    liveSummary: $('.live-summary'),
    livePillLabel: $('#live-pill-label'),
    busesSummary: $('#buses-summary'),
    busesRefresh: $('#buses-refresh'),
    busesList: $('#buses-list'),
    busesEmpty: $('#buses-empty'),
    busesEmptyRefresh: $('#buses-empty-refresh'),
    driverName: $('#driver-name'),
    driverEmail: $('#driver-email'),
    agencyCard: $('#driver-agency-card'),
    agencyForm: $('#agency-form'),
    agencySelect: $('#agency-select'),
    agencySelectLogo: $('#agency-select-logo'),
    agencySelectLogoImg: $('#agency-select-logo-img'),
    agencySelectIcon: $('#agency-select-icon'),
    agencySave: $('#agency-save'),
    agencySaveLabel: $('#agency-save-label'),
    agencyBadge: $('#agency-approval-badge'),
    agencyHint: $('#agency-hint'),
    agencyError: $('#agency-error'),
    nameForm: $('#name-form'),
    nameCard: $('#name-form'),
    nameInput: $('#name-input'),
    nameInputShell: $('#name-input') ? $('#name-input').closest('.plate-input-shell') : null,
    nameSaveStatus: $('#name-save-status'),
    nameSaveStatusText: $('#name-save-status-text'),
    nameSave: $('#name-save'),
    nameError: $('#name-error'),
    plateForm: $('#plate-form'),
    plateCard: $('#plate-form'),
    plateRow: $('#plate-form .plate-row'),
    plateInput: $('#plate-input'),
    plateInputShell: $('#plate-input') ? $('#plate-input').closest('.plate-input-shell') : null,
    plateSaveStatus: $('#plate-save-status'),
    plateSaveStatusText: $('#plate-save-status-text'),
    plateSave: $('#plate-save'),
    plateError: $('#plate-error'),
    travelStatus: $('#travel-status'),
    travelTitle: $('#travel-status-title'),
    travelText: $('#travel-status-text'),
    travelFacts: $('#travel-facts'),
    travelSpeed: $('#travel-speed'),
    travelAccuracy: $('#travel-accuracy'),
    travelUpdated: $('#travel-updated'),
    travelPosition: $('#travel-position'),
    travelToggle: $('#travel-toggle'),
    travelToggleLabel: $('#travel-toggle-label'),
    travelToggleHint: $('#travel-toggle-hint'),
    footerEmail: $('#tracking-account-email'),
    signOutBtn: $('#sign-out-btn')
  };

  if (!els.panel || !els.accountChip || !els.busesBtn) return;

  const state = {
    user: null,
    buses: [],
    drivers: [],
    busMarkers: new Map(),
    listItems: new Map(),
    driverLocation: null,
    driverOffMarker: null,
    driverOffPopup: null,
    passengerLocation: null,
    passengerLocationError: null,
    panelOpen: false,
    liveStarted: false,
    busUnsubscribe: null,
    driverUnsubscribe: null,
    pollTimer: null,
    agencyTimer: null,
    clockTimer: null,
    refreshing: false,
    refreshFailed: false,
    lastRefreshAt: 0,
    nameSaving: false,
    plateSaving: false,
    nameStatusTimer: null,
    plateStatusTimer: null,
    agencies: [],
    agenciesLoaded: false,
    agenciesLoading: false,
    agenciesFetchedAt: 0,
    agenciesError: '',
    agencyDraftId: '',
    agencySaving: false,
    agencyOptionsKey: '',
    driverStatusFetchedAt: 0
  };

  const travel = {
    active: false,
    starting: false,
    ending: false,
    watchId: null,
    heartbeatTimer: null,
    throttleTimer: null,
    lastFix: null,
    stableFix: null,
    fixAt: 0,
    lastSentAt: 0,
    inFlight: false,
    pendingFix: null,
    error: ''
  };

  // Direction arrows: one movement/heading tracker per live bus marker plus one
  // for the driver's own OFF TRAVEL marker (fed by rememberDriverFix).
  const driverHeadingTracker = createHeadingTracker();
  let driverDirectionTimer = null;

  /* ------------------------------------------------------------------------
     Generic helpers
     ------------------------------------------------------------------------ */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function iconSvg(name, className = '') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', `icon${className ? ` ${className}` : ''}`);
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function normalizePlate(value) {
    return String(value || '').trim().toUpperCase().replace(/\s+/g, ' ');
  }

  function normalizeName(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
  }

  function roleLabel(role) {
    return role === 'driver' ? 'Bus driver' : 'Passenger';
  }

  function formatRelative(timestamp, now = Date.now()) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return 'just now';
    const seconds = Math.max(0, Math.round((now - value) / 1000));
    if (seconds < 3) return 'just now';
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ago`;
  }

  function formatSpeed(speed) {
    const value = Number(speed);
    if (speed === null || speed === undefined || !Number.isFinite(value)) return '—';
    return `${Math.round(value)} km/h`;
  }

  function formatAccuracy(accuracy) {
    const value = Number(accuracy);
    if (accuracy === null || accuracy === undefined || !Number.isFinite(value)) return '—';
    if (value >= 1000) return `±${(value / 1000).toFixed(1)} km`;
    return `±${Math.max(1, Math.round(value))} m`;
  }

  function formatCoords(latlng) {
    return `${Number(latlng.lat).toFixed(5)}, ${Number(latlng.lng).toFixed(5)}`;
  }

  function isDriver() {
    return Boolean(state.user && state.user.role === 'driver');
  }

  function isPassenger() {
    return Boolean(state.user && state.user.role === 'passenger');
  }

  function normalizeAgencyStatus(value) {
    return value === 'pending' || value === 'approved' || value === 'rejected' ? value : 'none';
  }

  function isAgencyApproved(user) {
    return Boolean(
      user &&
      user.agencyId &&
      user.agencyName &&
      normalizeAgencyStatus(user.agencyApprovalStatus) === 'approved'
    );
  }

  function agencyGate(user) {
    if (!user || !user.agencyId) {
      return {
        code: 'none',
        text: 'Select a transportation agency and wait for approval before switching ON TRAVEL.',
        hint: 'Select an agency and get approved first'
      };
    }
    if (!user.agencyName) {
      return {
        code: 'unavailable',
        text: 'Your selected transportation agency is no longer available. Choose another agency and wait for approval.',
        hint: 'Choose an available agency'
      };
    }
    const status = normalizeAgencyStatus(user.agencyApprovalStatus);
    if (status === 'pending') {
      return {
        code: 'pending',
        text: `Waiting for ${user.agencyName} to approve your driver request. ON TRAVEL stays locked until approved.`,
        hint: 'Waiting for agency approval'
      };
    }
    if (status === 'rejected') {
      return {
        code: 'rejected',
        text: `${user.agencyName} rejected your driver request. Choose another agency or request approval again.`,
        hint: 'Agency approval required'
      };
    }
    if (status !== 'approved') {
      return {
        code: 'none',
        text: `Request approval from ${user.agencyName} to unlock ON TRAVEL.`,
        hint: 'Request agency approval first'
      };
    }
    return { code: 'approved', text: '', hint: '' };
  }

  function busHasPosition(bus) {
    return Boolean(
      bus &&
      Number.isFinite(Number(bus.lat)) &&
      Number.isFinite(Number(bus.lng)) &&
      Math.abs(Number(bus.lat)) <= 90 &&
      Math.abs(Number(bus.lng)) <= 180 &&
      bus.lat !== null &&
      bus.lng !== null &&
      bus.lat !== '' &&
      bus.lng !== ''
    );
  }

  function busLatLng(bus) {
    return geo.latLng(Number(bus.lat), Number(bus.lng));
  }

  function busPoint(bus) {
    return {
      lat: Number(bus.lat),
      lng: Number(bus.lng),
      label: `Bus ${bus.plateNumber || 'live bus'}`,
      address: `Live bus · ${bus.driverName || 'Unknown driver'}`,
      typeLabel: 'Live bus',
      source: 'bus'
    };
  }

  // Straight-line distance (meters) from the passenger's live location to a bus.
  function passengerBusDistance(bus) {
    if (!state.passengerLocation || !busHasPosition(bus)) return null;
    const passenger = geo.latLng(state.passengerLocation.lat, state.passengerLocation.lng);
    const meters = passenger.distanceTo(busLatLng(bus));
    return Number.isFinite(meters) && meters >= 0 ? meters : null;
  }

  function formatBusDistance(meters) {
    if (meters === null || meters === undefined) return '';
    const text = typeof bridge.formatDistance === 'function' ? bridge.formatDistance(meters) : '';
    return text && text !== '—' ? text : '';
  }

  // Proximity tier for the distance pill: green while the bus is a short walk
  // away, blue within a kilometer, neutral slate beyond that.
  function distanceLevel(meters) {
    const value = Number(meters);
    if (meters === null || meters === undefined || !Number.isFinite(value)) return '';
    if (value < 300) return 'is-near';
    if (value < 1000) return 'is-mid';
    return 'is-far';
  }

  // Shortest straight-line distance from the passenger to any running bus.
  function nearestBusDistance() {
    if (!state.passengerLocation || !state.buses.length) return null;
    let nearest = null;
    state.buses.forEach((bus) => {
      const meters = passengerBusDistance(bus);
      if (meters !== null && (nearest === null || meters < nearest)) nearest = meters;
    });
    return nearest;
  }

  function popupOptions() {
    return {
      className: 'waypoint-popup',
      maxWidth: 300,
      minWidth: 242,
      autoPanPaddingTopLeft: geo.point(18, 92),
      autoPanPaddingBottomRight: geo.point(18, 62),
      closeButton: true,
      closeOnEscapeKey: true
    };
  }

  /* ------------------------------------------------------------------------
     Account chip + role views
     ------------------------------------------------------------------------ */

  function updateBadge() {
    const count = state.buses.length;
    const hasBuses = count > 0;
    if (els.busesBadge) {
      els.busesBadge.hidden = !hasBuses;
      els.busesBadge.textContent = count > 9 ? '9+' : String(count);
    }
    els.busesBtn.classList.toggle('has-buses', hasBuses);
    if (state.user) {
      const label = isDriver() ? 'Open driver dashboard' : 'Show live buses';
      els.busesBtn.setAttribute('aria-label', hasBuses ? `${label}, ${count} running` : label);
    }
  }

  function renderRoleViews() {
    if (!state.user) return;
    const driver = isDriver();
    els.passengerView.hidden = driver;
    els.driverView.hidden = !driver;
    els.panelTitle.textContent = driver ? 'Driver dashboard' : 'Live buses';
    els.panelSubtitle.textContent = driver ? 'Share your bus with passengers' : 'Travel status and live distance';
    els.panelIconUse.setAttribute('href', driver ? '#i-bus' : '#i-users');
    els.panelClose.setAttribute('aria-label', driver ? 'Close driver dashboard' : 'Close live buses');
    if (driver) {
      renderDriverView();
    } else {
      hideDriverOffTravelMarker();
      renderBusList();
      updatePassengerSummary();
    }
  }

  function rememberRoleHint(role) {
    try {
      if (role === 'admin') window.localStorage.setItem('waypoint.role.v1', 'admin');
      else if (window.localStorage.getItem('waypoint.role.v1') === 'admin') window.localStorage.removeItem('waypoint.role.v1');
    } catch (error) {
      // Storage can be unavailable in locked-down browsers.
    }
  }

  function applyUser(user) {
    // Administrators have a dedicated no-map dashboard; never render the map
    // tracking UI for them.
    if (user && user.role === 'admin') {
      rememberRoleHint('admin');
      window.location.replace('pages/admin.html');
      return;
    }
    rememberRoleHint(user ? user.role : 'guest');
    const previous = state.user;
    const sameUser = Boolean(previous && user && String(previous.id) === String(user.id));
    state.user = user || null;
    const role = state.user ? state.user.role : 'guest';
    document.body.dataset.role = role;
    if (typeof bridge.syncRoleView === 'function') bridge.syncRoleView(role);

    els.accountSignin.hidden = Boolean(state.user);
    els.accountChip.hidden = !state.user;
    els.busesBtn.hidden = !state.user;

    // Keep live passenger distances when the same account profile is refreshed
    // (for example after saving a new full name); only clear on account change.
    if (!sameUser) {
      state.passengerLocation = null;
      state.passengerLocationError = null;
    }

    if (!state.user) {
      state.agencyDraftId = '';
      state.agencies = [];
      state.agenciesLoaded = false;
      state.agenciesFetchedAt = 0;
      state.agencyOptionsKey = '';
      if (previous) {
        stopTravelSession();
        stopLiveUpdates();
        clearBuses();
        closePanel();
      } else {
        hideDriverOffTravelMarker();
        state.driverLocation = null;
      }
      return;
    }

    if (!sameUser) {
      state.agencyDraftId = state.user.agencyId || '';
      state.agenciesLoaded = false;
      state.agenciesFetchedAt = 0;
      state.agencyOptionsKey = '';
      state.driverStatusFetchedAt = 0;
    } else if (previous && state.agencyDraftId === (previous.agencyId || '')) {
      state.agencyDraftId = state.user.agencyId || '';
    }

    els.accountName.textContent = state.user.name || state.user.email;
    els.accountRoleLabel.textContent = roleLabel(state.user.role);
    els.accountChip.title = isDriver() ? 'Open driver dashboard' : 'Open live buses';
    els.accountChip.setAttribute('aria-label', `${isDriver() ? 'Driver dashboard' : 'Live buses'} — ${state.user.name || state.user.email}`);
    els.busesBtn.title = isDriver() ? 'Driver dashboard' : 'Live buses';
    els.busesBtn.dataset.tooltip = isDriver() ? 'Driver dashboard' : 'Live buses';
    els.footerEmail.textContent = state.user.email;

    updateBadge();
    renderRoleViews();
    if (isDriver()) {
      loadAgencies();
      refreshDriverAgencyState();
    }
  }

  /* ------------------------------------------------------------------------
     Live buses: data flow
     ------------------------------------------------------------------------ */

  function applyBuses(list) {
    if (!state.user) return;
    const buses = (Array.isArray(list) ? list : [])
      .filter((bus) => bus && bus.id && bus.active !== false)
      .map((bus) => ({
        id: String(bus.id),
        driverName: String(bus.driverName || 'Unknown driver'),
        plateNumber: String(bus.plateNumber || 'Bus'),
        lat: bus.lat === null || bus.lat === undefined || bus.lat === '' ? null : Number(bus.lat),
        lng: bus.lng === null || bus.lng === undefined || bus.lng === '' ? null : Number(bus.lng),
        accuracy: bus.accuracy === null || bus.accuracy === undefined ? null : Number(bus.accuracy),
        speed: bus.speed === null || bus.speed === undefined ? null : Number(bus.speed),
        heading: bus.heading === null || bus.heading === undefined ? null : Number(bus.heading),
        updatedAt: Number(bus.updatedAt) || 0,
        startedAt: Number(bus.startedAt) || Number(bus.updatedAt) || 0,
        active: true
      }));
    state.buses = buses;
    updateBusMarkers();
    updateBadge();
    if (isPassenger()) {
      renderBusList();
      updatePassengerSummary();
    }
  }

  function applyDrivers(list) {
    if (!state.user) return;
    state.drivers = (Array.isArray(list) ? list : [])
      .filter((driver) => driver && driver.id && driver.plateNumber)
      .map((driver) => ({
        id: String(driver.id),
        driverName: String(driver.driverName || 'Unknown driver'),
        plateNumber: String(driver.plateNumber || 'Bus'),
        travelActive: driver.travelActive === true,
        updatedAt: Number(driver.updatedAt) || 0
      }));
    if (isPassenger()) renderBusList();
  }

  function clearBuses() {
    state.buses = [];
    state.drivers = [];
    state.busMarkers.forEach((entry) => {
      layers.buses.removeLayer(entry.marker);
    });
    state.busMarkers.clear();
    state.listItems.forEach((item) => item.root.remove());
    state.listItems.clear();
    if (els.busesList) els.busesList.replaceChildren();
    if (els.busesBadge) els.busesBadge.hidden = true;
    els.busesBtn.classList.remove('has-buses');
  }

  async function refreshBuses({ manual = false } = {}) {
    if (!state.user || state.refreshing) return;
    state.refreshing = true;
    if (manual && els.busesRefresh) els.busesRefresh.classList.add('is-spinning');
    try {
      const [busesResult, driversResult] = await Promise.allSettled([
        Backend.getBuses(),
        typeof Backend.getDrivers === 'function' ? Backend.getDrivers() : Promise.resolve(null)
      ]);
      if (busesResult.status === 'rejected') throw busesResult.reason;
      if (!state.user) return;
      state.lastRefreshAt = Date.now();
      state.refreshFailed = false;
      applyBuses(busesResult.value);
      if (driversResult.status === 'fulfilled' && Array.isArray(driversResult.value)) {
        applyDrivers(driversResult.value);
      }
    } catch (error) {
      if (!state.user) return;
      state.refreshFailed = true;
      if (isPassenger()) updatePassengerSummary();
      if (manual) showToast('Could not refresh live buses. Check your connection and try again.', 'error');
    } finally {
      state.refreshing = false;
      if (els.busesRefresh) els.busesRefresh.classList.remove('is-spinning');
      if (isDriver()) {
        loadAgencies();
        refreshDriverAgencyState();
      }
    }
  }

  function startLiveUpdates() {
    if (!state.user || state.liveStarted) return;
    state.liveStarted = true;

    if (typeof Backend.subscribeBuses === 'function') {
      state.busUnsubscribe = Backend.subscribeBuses((buses) => {
        if (!state.user) return;
        state.lastRefreshAt = Date.now();
        state.refreshFailed = false;
        applyBuses(buses);
      });
    }
    if (typeof Backend.subscribeDrivers === 'function') {
      state.driverUnsubscribe = Backend.subscribeDrivers((drivers) => {
        if (!state.user) return;
        applyDrivers(drivers);
      });
    }
    refreshBuses();

    // Firebase Realtime Database pushes changes live, so polling is only a
    // slow safety net there; server mode polls every 12s, local demo every 4s.
    const mode = Backend.getMode();
    const interval = mode === 'firebase' ? 30000 : (mode === 'server' ? 12000 : 4000);
    state.pollTimer = window.setInterval(() => {
      if (!document.hidden && state.user) refreshBuses();
    }, interval);

    if (isDriver() && state.agencyTimer === null) {
      state.agencyTimer = window.setInterval(() => {
        if (document.hidden || !state.user || !isDriver()) return;
        loadAgencies();
        refreshDriverAgencyState({ silent: true });
      }, 5000);
    }

    if (state.clockTimer === null) {
      state.clockTimer = window.setInterval(() => {
        if (!document.hidden) tickClocks();
      }, 2000);
    }
  }

  function stopLiveUpdates() {
    if (state.busUnsubscribe) {
      try {
        state.busUnsubscribe();
      } catch (error) {
        // ignore unsubscribe errors
      }
      state.busUnsubscribe = null;
    }
    if (state.driverUnsubscribe) {
      try {
        state.driverUnsubscribe();
      } catch (error) {
        // ignore unsubscribe errors
      }
      state.driverUnsubscribe = null;
    }
    if (state.pollTimer !== null) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    if (state.agencyTimer !== null) {
      window.clearInterval(state.agencyTimer);
      state.agencyTimer = null;
    }
    state.liveStarted = false;
  }

  function tickClocks() {
    const now = Date.now();
    state.listItems.forEach((item) => {
      const updatedAt = Number(item.updated.dataset.updatedAt);
      if (updatedAt > 0) item.updated.textContent = `Updated ${formatRelative(updatedAt, now)}`;
    });
    if (isDriver() && travel.active && travel.fixAt) {
      els.travelUpdated.textContent = formatRelative(travel.fixAt, now);
    }
    if (isPassenger()) {
      // Distances and travel states shift as buses move: refresh the board
      // order, the summary and the pin chips on every clock tick.
      renderBusList();
      updatePassengerSummary();
      updateBusMarkerDistances();
    }
  }

  /* ------------------------------------------------------------------------
     Live bus markers on the map
     ------------------------------------------------------------------------ */

  function createBusIcon(bus) {
    const plate = escapeHtml(bus.plateNumber || 'Bus');
    const pinShape =
      'M32 80.5C29.6 77.2 10 53.7 10 31.8 10 18.9 19.8 9 32 9s22 9.9 22 22.8c0 21.9-19.6 45.4-22 48.7Z';
    return geo.divIcon({
      className: 'waypoint-div-icon bus-div-icon',
      html:
        '<div class="bus-marker">' +
        '<span class="bus-marker-label">' +
        '<span class="bus-marker-live-dot" aria-hidden="true"></span>' +
        `<span class="bus-marker-plate">${plate}</span>` +
        '<span class="bus-marker-distance" hidden></span>' +
        '</span>' +
        '<span class="bus-marker-pulse" aria-hidden="true"></span>' +
        '<span class="bus-marker-pulse bus-marker-pulse--late" aria-hidden="true"></span>' +
        '<span class="bus-marker-pin-group" aria-hidden="true">' +
        '<svg class="bus-marker-pin" viewBox="0 0 64 84" focusable="false">' +
        `<path d="${pinShape}" fill="url(#passengerPinFill)" stroke="#ffffff" stroke-width="3.2" stroke-linejoin="round"/>` +
        `<path d="${pinShape}" fill="url(#passengerPinGlow)"/>` +
        '<circle cx="32" cy="31.8" r="17.6" fill="#ffffff"/>' +
        '<circle cx="32" cy="31.8" r="17.6" fill="none" stroke="#dbe8ff" stroke-width="1"/>' +
        '</svg>' +
        '<svg class="bus-marker-bus" viewBox="0 0 128 96" focusable="false"><use href="#i-bus-3d"></use></svg>' +
        '<span class="marker-heading" aria-hidden="true">' +
        '<svg class="marker-heading-arrow" viewBox="0 0 12 12" focusable="false">' +
        '<path d="M6 0.8 11.2 10.6 6 8.6 0.8 10.6Z"/>' +
        '</svg>' +
        '</span>' +
        '</span>' +
        '<span class="bus-marker-anchor" aria-hidden="true"></span>' +
        '</div>',
      iconSize: [64, 88],
      iconAnchor: [32, 82],
      popupAnchor: [0, -114]
    });
  }

  function createBusPopup(bus) {
    const card = el('div', 'popup-card bus-popup');
    let currentBus = bus;

    const head = el('div', 'popup-head');
    const eyebrow = el('span', 'popup-eyebrow popup-eyebrow--green');
    eyebrow.appendChild(iconSvg('bus-3d', 'bus-popup-icon'));
    eyebrow.appendChild(document.createTextNode(' ON TRAVEL'));
    head.append(eyebrow);

    const nameRow = el('p', 'popup-description bus-popup-row');
    nameRow.append(document.createTextNode('Driver: '));
    const driverName = el('strong');
    nameRow.appendChild(driverName);

    const plateRow = el('p', 'popup-description bus-popup-row');
    plateRow.append(document.createTextNode('Plate Number: '));
    const plateNumber = el('strong');
    plateRow.appendChild(plateNumber);

    const meta = el('div', 'bus-popup-meta');
    const speed = el('span');
    speed.appendChild(iconSvg('navigation'));
    const speedText = el('span');
    speed.appendChild(speedText);
    const distance = el('span', 'bus-popup-distance');
    distance.hidden = true;
    distance.appendChild(iconSvg('route'));
    const distanceText = el('span');
    distance.appendChild(distanceText);
    const updated = el('span');
    updated.appendChild(iconSvg('clock'));
    const updatedText = el('span');
    updated.appendChild(updatedText);
    meta.append(distance, speed, updated);

    const actions = el('div', 'popup-actions');
    const directionsBtn = el('button', 'popup-btn popup-btn--primary');
    directionsBtn.type = 'button';
    directionsBtn.appendChild(iconSvg('directions'));
    directionsBtn.appendChild(document.createTextNode('Directions to bus'));
    directionsBtn.addEventListener('click', () => {
      map.closePopup();
      openDirectionsToBus(currentBus);
    });

    const centerBtn = el('button', 'popup-btn popup-btn--secondary popup-btn--icon');
    centerBtn.type = 'button';
    centerBtn.setAttribute('aria-label', 'Center on this bus');
    centerBtn.title = 'Center on this bus';
    centerBtn.appendChild(iconSvg('locate'));
    centerBtn.addEventListener('click', () => {
      map.closePopup();
      focusBus(currentBus);
    });
    actions.append(directionsBtn, centerBtn);

    card.append(head, nameRow, plateRow, meta, actions);

    // Update the existing DOM in place so an open popup is never torn down while
    // a passenger is reading it or reaching for its buttons.
    function update(nextBus) {
      currentBus = nextBus;
      driverName.textContent = nextBus.driverName || 'Unknown driver';
      plateNumber.textContent = nextBus.plateNumber || '—';
      speedText.textContent = formatSpeed(nextBus.speed);
      const meters = passengerBusDistance(nextBus);
      const distanceLabel = formatBusDistance(meters);
      distance.hidden = !distanceLabel;
      distanceText.textContent = distanceLabel ? `${distanceLabel} away from your position` : '';
      updatedText.textContent = `Updated ${formatRelative(nextBus.updatedAt)}`;
    }

    update(bus);
    return { card, update };
  }

  // Feed a live bus record into its direction tracker. Backend speed is km/h;
  // the tracker works in m/s. Device heading wins when present, otherwise the
  // bearing between updates is used.
  function updateBusTracker(tracker, bus) {
    const speedKmh = bus.speed === null || bus.speed === undefined ? null : Number(bus.speed);
    const speedMs = Number.isFinite(speedKmh) && speedKmh >= 0 ? speedKmh / 3.6 : null;
    return tracker.update({
      lat: Number(bus.lat),
      lng: Number(bus.lng),
      heading: bus.heading,
      speed: speedMs,
      time: Date.now()
    });
  }

  function updateBusMarkers() {
    if (!state.user) return;
    const visible = state.buses.filter((bus) => {
      if (!busHasPosition(bus)) return false;
      // While OFF TRAVEL the driver sees their own slate OFF TRAVEL marker instead
      // of a stale live bus marker for their bus.
      if (isDriver() && !travel.active && String(bus.id) === String(state.user.id)) return false;
      return true;
    });
    const seen = new Set();

    visible.forEach((bus) => {
      const id = String(bus.id);
      seen.add(id);
      const latlng = [Number(bus.lat), Number(bus.lng)];
      let entry = state.busMarkers.get(id);

      if (!entry) {
        const popup = createBusPopup(bus);
        const marker = geo.marker(latlng, {
          icon: createBusIcon(bus),
          title: `Live bus ${bus.plateNumber || ''}`.trim(),
          alt: `Live bus ${bus.plateNumber || ''}`.trim(),
          zIndexOffset: 600,
          keyboard: true,
          riseOnHover: true
        });
        marker.bindPopup(geo.popup(popupOptions()).setContent(popup.card));
        marker.addTo(layers.buses);
        const headingTracker = createHeadingTracker();
        const direction = updateBusTracker(headingTracker, bus);
        setMarkerDirection(marker, direction.heading, direction.moving);
        entry = {
          marker,
          plateNumber: bus.plateNumber,
          title: `Live bus ${bus.plateNumber || ''}`.trim(),
          updatePopup: popup.update,
          headingTracker
        };
        state.busMarkers.set(id, entry);
        return;
      }

      const direction = updateBusTracker(entry.headingTracker, bus);
      entry.marker.setLatLng(latlng);
      setMarkerDirection(entry.marker, direction.heading, direction.moving);
      entry.updatePopup(bus);
      if (entry.marker.isPopupOpen()) {
        const openPopup = entry.marker.getPopup();
        if (openPopup) openPopup.setLatLng(latlng);
      }
      if (entry.plateNumber !== bus.plateNumber) {
        entry.plateNumber = bus.plateNumber;
        entry.title = `Live bus ${bus.plateNumber || ''}`.trim();
        const element = entry.marker.getElement();
        if (element) {
          element.title = entry.title;
          element.setAttribute('aria-label', entry.title);
          const label = element.querySelector('.bus-marker-plate');
          if (label) label.textContent = bus.plateNumber || 'Bus';
        }
      }
    });

    state.busMarkers.forEach((entry, id) => {
      if (seen.has(id)) return;
      layers.buses.removeLayer(entry.marker);
      state.busMarkers.delete(id);
    });

    updateBusMarkerDistances();
  }

  // Live "distance from you" chip inside each bus pin label (passenger view
  // only). Updates in place so the marker is never torn down.
  function updateBusMarkerDistances() {
    if (!isPassenger()) return;
    state.busMarkers.forEach((entry, id) => {
      const element = entry.marker.getElement();
      const distanceEl = element ? element.querySelector('.bus-marker-distance') : null;
      if (!distanceEl) return;
      const bus = state.buses.find((candidate) => String(candidate.id) === String(id));
      const text = formatBusDistance(bus ? passengerBusDistance(bus) : null);
      if (text) {
        distanceEl.textContent = text;
        distanceEl.hidden = false;
      } else {
        distanceEl.hidden = true;
      }
    });
  }

  function focusBus(bus) {
    if (!busHasPosition(bus)) {
      showToast('This bus has not shared a GPS position yet.', 'info');
      return;
    }
    const isMobile = window.matchMedia('(max-width: 760px)').matches;
    // On phones the panel is a bottom sheet; close it so the bus and its popup are visible.
    if (isMobile && state.panelOpen) closePanel();

    if (document.body.classList.contains('directions-open')) bridge.closeDirections();

    const latlng = busLatLng(bus);
    const bounds = geo.latLngBounds(latlng, latlng);
    const panel = document.body.classList.contains('directions-open') ? $('#directions-panel') : (state.panelOpen ? els.panel : null);
    const paddingTopLeft = panel && !isMobile
      ? geo.point(Math.ceil(panel.getBoundingClientRect().right + 34), 96)
      : geo.point(30, isMobile ? 96 : 96);
    const paddingBottomRight = isMobile ? geo.point(30, 70) : geo.point(84, 74);

    map.flyToBounds(bounds, {
      paddingTopLeft,
      paddingBottomRight,
      maxZoom: 16.5,
      animate: !bridge.prefersReducedMotion,
      duration: 0.7
    });

    const entry = state.busMarkers.get(String(bus.id));
    if (entry) {
      window.setTimeout(() => {
        if (!state.busMarkers.has(String(bus.id))) return;
        entry.marker.openPopup();
      }, bridge.prefersReducedMotion ? 0 : 700);
    }
  }

  function openDirectionsToBus(bus) {
    if (!busHasPosition(bus)) {
      showToast('This bus has not shared a GPS position yet.', 'info');
      return;
    }
    bridge.openDirections({ destination: busPoint(bus) });
  }

  /* ------------------------------------------------------------------------
     Passenger view: unified bus board (ON TRAVEL / OFF TRAVEL + live distance)
     ------------------------------------------------------------------------ */

  function createBusItem(entry) {
    const root = el('div', 'bus-item');
    root.setAttribute('role', 'listitem');
    root.dataset.busId = entry.id;

    const main = el('button', 'bus-item-main');
    main.type = 'button';
    main.dataset.busAction = 'show';

    const iconWrap = el('span', 'bus-item-icon');
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(iconSvg('bus'));

    const text = el('span', 'bus-item-text');
    const head = el('span', 'bus-item-head');
    const plate = el('strong', 'bus-item-plate');
    const status = el('span', 'status-chip');
    const statusDot = el('span', 'status-chip-dot');
    statusDot.setAttribute('aria-hidden', 'true');
    const statusText = el('span', 'status-chip-text');
    status.append(statusDot, statusText);
    head.append(plate, status);
    const driver = el('span', 'bus-item-driver');
    const meta = el('span', 'bus-item-meta');
    const speed = el('span', 'bus-item-speed');
    const dot = el('span', 'bus-item-dot');
    dot.setAttribute('aria-hidden', 'true');
    const updated = el('span', 'bus-item-updated');
    meta.append(speed, dot, updated);
    text.append(head, driver, meta);
    main.append(iconWrap, text);

    const side = el('div', 'bus-item-side');
    const distance = el('span', 'bus-item-distance');
    distance.hidden = true;
    distance.setAttribute('aria-hidden', 'true');
    distance.title = 'Straight-line distance from your live location';
    const distanceValue = el('strong', 'bus-item-distance-value');
    const distanceCaption = el('span', 'bus-item-distance-caption', 'away');
    distance.append(distanceValue, distanceCaption);
    const directionsBtn = el('button', 'bus-item-directions');
    directionsBtn.type = 'button';
    directionsBtn.dataset.busAction = 'directions';
    directionsBtn.title = 'Driving directions to this bus';
    directionsBtn.appendChild(iconSvg('directions'));
    side.append(distance, directionsBtn);

    root.append(main, side);
    return {
      root,
      main,
      plate,
      status,
      statusText,
      driver,
      speed,
      dot,
      updated,
      distance,
      distanceValue,
      directionsBtn
    };
  }

  function updateBusItem(item, entry, now) {
    const plate = entry.plateNumber || 'Bus';
    const active = entry.travelActive;
    item.root.dataset.busId = entry.id;
    item.root.classList.toggle('is-off', !active);
    item.plate.textContent = plate;
    item.driver.textContent = `Driver: ${entry.driverName || 'Unknown driver'}`;

    item.status.classList.toggle('status-chip--on', active);
    item.status.classList.toggle('status-chip--off', !active);
    item.statusText.textContent = active ? 'ON TRAVEL' : 'OFF TRAVEL';

    const bus = active ? entry.bus : null;
    const updatedAt = (bus && bus.updatedAt) || entry.updatedAt || 0;
    const hasSpeed = Boolean(bus) && bus.speed !== null && Number.isFinite(bus.speed);
    item.speed.hidden = !hasSpeed;
    item.dot.hidden = !hasSpeed;
    if (hasSpeed) item.speed.textContent = formatSpeed(bus.speed);
    item.updated.dataset.updatedAt = String(updatedAt);
    item.updated.textContent = updatedAt > 0
      ? `Updated ${formatRelative(updatedAt, now)}`
      : 'Not updated yet';

    const meters = passengerBusDistance(bus);
    const distance = formatBusDistance(meters);
    item.distance.hidden = !distance;
    item.distance.classList.remove('is-near', 'is-mid', 'is-far');
    if (distance) {
      item.distanceValue.textContent = distance;
      const level = distanceLevel(meters);
      if (level) item.distance.classList.add(level);
    }

    item.directionsBtn.hidden = !entry.hasPosition;
    item.main.disabled = !active;
    item.main.setAttribute(
      'aria-label',
      active
        ? `Show bus ${plate} on the map${distance ? `, about ${distance} from you` : ''}. Driver is ON TRAVEL.`
        : `Driver ${entry.driverName || 'Unknown driver'}, bus ${plate}, is OFF TRAVEL.`
    );
    item.main.title = active ? 'Show this bus on the map' : 'This driver is currently OFF TRAVEL';
    item.directionsBtn.setAttribute('aria-label', `Directions to bus ${plate}`);
  }

  // Merge the driver directory (every registered driver with a plate) with the
  // live bus feed, so the dashboard shows each bus exactly once in either
  // travel state; ON TRAVEL buses additionally carry live GPS data.
  function buildBusEntries() {
    const entries = [];
    const seen = new Set();

    state.drivers.forEach((driver) => {
      const id = String(driver.id);
      seen.add(id);
      const bus = state.buses.find((candidate) => String(candidate.id) === id) || null;
      entries.push({
        id,
        plateNumber: driver.plateNumber || (bus && bus.plateNumber) || 'Bus',
        driverName: driver.driverName || (bus && bus.driverName) || 'Unknown driver',
        travelActive: driver.travelActive === true || Boolean(bus),
        hasPosition: Boolean(bus && busHasPosition(bus)),
        updatedAt: driver.updatedAt || (bus && bus.updatedAt) || 0,
        bus
      });
    });

    // Live buses without a matching driver record still belong on the board.
    state.buses.forEach((bus) => {
      const id = String(bus.id);
      if (seen.has(id)) return;
      entries.push({
        id,
        plateNumber: bus.plateNumber || 'Bus',
        driverName: bus.driverName || 'Unknown driver',
        travelActive: true,
        hasPosition: busHasPosition(bus),
        updatedAt: bus.updatedAt || 0,
        bus
      });
    });

    return entries;
  }

  function renderBusList() {
    if (!isPassenger() || !els.busesList) return;
    const entries = buildBusEntries();
    const now = Date.now();
    const seen = new Set();

    entries.forEach((entry) => {
      seen.add(entry.id);
      let item = state.listItems.get(entry.id);
      if (!item) {
        item = createBusItem(entry);
        state.listItems.set(entry.id, item);
        els.busesList.appendChild(item.root);
      }
      updateBusItem(item, entry, now);
    });

    // Remove items for buses and drivers that are gone.
    Array.from(state.listItems.keys()).forEach((id) => {
      if (seen.has(id)) return;
      const item = state.listItems.get(id);
      item.root.remove();
      state.listItems.delete(id);
    });

    // Board order: nearest ON TRAVEL bus first, then ON TRAVEL without a GPS
    // position, then OFF TRAVEL. Ties keep their previous (server) order.
    const rank = (entry) => (entry.travelActive ? (entry.hasPosition ? 0 : 1) : 2);
    const ordered = entries
      .map((entry, index) => ({
        entry,
        index,
        rank: rank(entry),
        meters: entry.hasPosition ? passengerBusDistance(entry.bus) : null
      }))
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (
          a.rank === 0 &&
          state.passengerLocation &&
          a.meters !== null &&
          b.meters !== null &&
          a.meters !== b.meters
        ) {
          return a.meters - b.meters;
        }
        return a.index - b.index;
      })
      .map((meta) => meta.entry);

    // Keep DOM order in sync without moving focused nodes needlessly.
    ordered.forEach((entry, index) => {
      const item = state.listItems.get(entry.id);
      if (!item) return;
      const current = els.busesList.children[index];
      if (current !== item.root) els.busesList.insertBefore(item.root, current || null);
    });

    els.busesEmpty.hidden = entries.length > 0;
    els.busesList.hidden = entries.length === 0;
  }

  function updatePassengerSummary() {
    if (!els.liveSummary) return;
    const count = state.buses.length;
    if (state.refreshFailed) {
      els.liveSummary.classList.add('is-offline');
      els.livePillLabel.textContent = 'Offline';
      els.busesSummary.textContent = 'Live updates paused — retrying…';
      return;
    }
    els.liveSummary.classList.remove('is-offline');
    els.livePillLabel.textContent = 'Live';
    if (!state.lastRefreshAt) {
      els.busesSummary.textContent = 'Connecting…';
    } else if (count === 0) {
      els.busesSummary.textContent = 'No driver is ON TRAVEL right now';
    } else {
      const base = count === 1 ? '1 bus on the road' : `${count} buses on the road`;
      const nearest = formatBusDistance(nearestBusDistance());
      els.busesSummary.textContent = !nearest
        ? base
        : count === 1
          ? `${base} · ${nearest} away`
          : `${base} · nearest ${nearest}`;
    }
  }

  /* ------------------------------------------------------------------------
     Passenger view: live device GPS (distance source — no dashboard card)
     ------------------------------------------------------------------------ */

  function passengerLocationErrorMessage(code) {
    if (code === 1) return 'Location permission denied';
    if (code === 2) return 'Location unavailable';
    if (code === 3) return 'Location request timed out';
    return 'Location unavailable';
  }

  function handlePassengerLocation(detail) {
    if (!isPassenger() || !detail) return;
    const lat = Number(detail.lat);
    const lng = Number(detail.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
    const rawAccuracy = detail.accuracy;
    const accuracy = rawAccuracy === null || rawAccuracy === undefined || rawAccuracy === '' ? null : Number(rawAccuracy);
    const firstFix = !state.passengerLocation;
    state.passengerLocation = {
      lat,
      lng,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
      updatedAt: Date.now()
    };
    state.passengerLocationError = null;
    // Refresh the live distance chips on the map pins right away too.
    updateBusMarkerDistances();
    if (firstFix) {
      // Distances just became available: show them right away instead of
      // waiting for the next clock tick.
      renderBusList();
      updatePassengerSummary();
    }
  }

  function handlePassengerLocationError(detail) {
    if (!isPassenger()) return;
    const code = detail && typeof detail.code === 'number' ? detail.code : -1;
    if (code === 1) {
      state.passengerLocation = null;
      state.passengerLocationError = {
        message: 'Location permission denied',
        hint: 'Allow location access in your browser settings, then tap the map locate button.'
      };
      // Without a live position the distances are no longer meaningful.
      renderBusList();
      updatePassengerSummary();
      updateBusMarkerDistances();
      return;
    }
    // Timeouts or temporarily unavailable GPS: the watch keeps retrying, and
    // the last known fix keeps feeding distances.
    if (state.passengerLocation) return;
    state.passengerLocationError = {
      message: passengerLocationErrorMessage(code),
      hint: 'Tap the map locate button to try again.'
    };
  }

  function handleBusListClick(event) {
    const actionButton = event.target.closest('[data-bus-action]');
    if (!actionButton || !els.busesList.contains(actionButton)) return;
    const item = actionButton.closest('.bus-item');
    if (!item) return;
    const entry = buildBusEntries().find((candidate) => candidate.id === String(item.dataset.busId));
    if (!entry) return;
    const bus = state.buses.find((candidate) => String(candidate.id) === entry.id) || null;

    if (actionButton.dataset.busAction === 'directions') {
      if (!bus || !busHasPosition(bus)) {
        showToast(`Bus ${entry.plateNumber} has not shared a GPS position yet.`, 'info');
        return;
      }
      openDirectionsToBus(bus);
      return;
    }

    if (!entry.travelActive) return;
    if (!bus || !busHasPosition(bus)) {
      showToast(`Bus ${entry.plateNumber} is ON TRAVEL but has not shared a GPS position yet.`, 'info');
      return;
    }
    focusBus(bus);
  }

  /* ------------------------------------------------------------------------
     Driver: geolocation helpers
     ------------------------------------------------------------------------ */

  function geolocationError(error) {
    const code = error && typeof error.code === 'number' ? error.code : -1;
    if (code === 1) return new Error('Location permission was denied. Allow location access for this site, then try again.');
    if (code === 2) return new Error('Your location could not be determined. Check that location services are on and try again.');
    if (code === 3) return new Error('Getting your location timed out. Move to an open area and try again.');
    return new Error('Your location could not be determined right now. Please try again.');
  }

  function ensureGeolocation() {
    if (!('geolocation' in navigator)) {
      showToast('This browser does not support location sharing, so travel cannot be started.', 'error');
      return false;
    }
    if (!window.isSecureContext) {
      showToast('Location sharing needs a secure connection. Open this page over HTTPS or localhost and try again.', 'error');
      return false;
    }
    return true;
  }

  function fixFromPosition(position) {
    const coords = (position && position.coords) || {};
    const lat = Number(coords.latitude);
    const lng = Number(coords.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new Error('Your device returned an invalid GPS position. Please try again.');
    }
    const accuracy = Number(coords.accuracy);
    const speedMs = coords.speed === null || coords.speed === undefined ? NaN : Number(coords.speed);
    const heading = coords.heading === null || coords.heading === undefined ? NaN : Number(coords.heading);
    return {
      lat,
      lng,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? Math.min(100000, Math.round(accuracy * 10) / 10) : null,
      speed: Number.isFinite(speedMs) && speedMs >= 0 ? Math.min(120, Math.round(speedMs * 36) / 10) : null,
      heading: Number.isFinite(heading) && heading >= 0 && heading < 360 ? Math.round(heading * 10) / 10 : null
    };
  }

  // Shared GPS stabilizer (same algorithm as the passenger pin in app.js):
  // freezes the published bus position while the phone is stationary and only
  // publishes again when the device truly moves.
  const driverStabilizer = typeof bridge.createGpsStabilizer === 'function'
    ? bridge.createGpsStabilizer()
    : null;

  function stabilizeFix(fix) {
    if (!driverStabilizer) return { accepted: true, moved: true, fix };
    // fixFromPosition reports speed in km/h; the stabilizer expects m/s.
    const speedMs = fix.speed === null || fix.speed === undefined ? null : fix.speed / 3.6;
    const result = driverStabilizer.accept(fix.lat, fix.lng, fix.accuracy, speedMs);
    return {
      accepted: result.accepted,
      moved: result.moved,
      fix: { ...fix, lat: result.lat, lng: result.lng }
    };
  }

  function getCurrentFix() {
    return new Promise((resolve, reject) => {
      try {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            try {
              resolve(fixFromPosition(position));
            } catch (error) {
              reject(error);
            }
          },
          (error) => reject(geolocationError(error)),
          { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 }
        );
      } catch (error) {
        reject(geolocationError(error));
      }
    });
  }

  /* ------------------------------------------------------------------------
     Driver: OFF TRAVEL location marker (driver-only map presence)
     ------------------------------------------------------------------------ */

  function rememberDriverFix(fix) {
    if (!fix) return;
    const lat = Number(fix.lat);
    const lng = Number(fix.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
    const accuracy = fix.accuracy === null || fix.accuracy === undefined ? null : Number(fix.accuracy);
    const headingRaw = fix.heading === null || fix.heading === undefined ? NaN : Number(fix.heading);
    const heading = Number.isFinite(headingRaw) && headingRaw >= 0 && headingRaw < 360 ? headingRaw : null;
    // Driver fixes from tracking carry speed in km/h; locations forwarded from
    // app.js carry coords.speed in m/s as `speedMs`.
    let speedMs = null;
    const bridgeSpeed = fix.speedMs === null || fix.speedMs === undefined ? NaN : Number(fix.speedMs);
    const fixSpeed = fix.speed === null || fix.speed === undefined ? NaN : Number(fix.speed);
    if (Number.isFinite(bridgeSpeed) && bridgeSpeed >= 0) speedMs = bridgeSpeed;
    else if (Number.isFinite(fixSpeed) && fixSpeed >= 0) speedMs = fixSpeed / 3.6;
    const now = Date.now();
    const direction = driverHeadingTracker.update({
      lat,
      lng,
      heading,
      speed: speedMs,
      time: now
    });
    state.driverLocation = {
      lat,
      lng,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
      heading: direction.heading,
      moving: direction.moving,
      updatedAt: now
    };
  }

  function centerOnDriverLocation() {
    if (!state.driverLocation) return;
    if (typeof bridge.focusUserLocation === 'function') {
      bridge.focusUserLocation(state.driverLocation, { animate: true });
    }
  }

  function createDriverOffTravelIcon() {
    const pinShape =
      'M32 80.5C29.6 77.2 10 53.7 10 31.8 10 18.9 19.8 9 32 9s22 9.9 22 22.8c0 21.9-19.6 45.4-22 48.7Z';
    return geo.divIcon({
      className: 'waypoint-div-icon bus-div-icon driver-off-div-icon',
      html:
        '<div class="bus-marker driver-off-marker">' +
        '<span class="bus-marker-label driver-off-marker-label">' +
        '<span class="bus-marker-live-dot driver-off-marker-dot" aria-hidden="true"></span>' +
        '<span class="bus-marker-plate">OFF TRAVEL</span>' +
        '</span>' +
        '<span class="bus-marker-pin-group" aria-hidden="true">' +
        '<svg class="bus-marker-pin" viewBox="0 0 64 84" focusable="false">' +
        `<path d="${pinShape}" fill="url(#offTravelPinFill)" stroke="#ffffff" stroke-width="3.2" stroke-linejoin="round"/>` +
        `<path d="${pinShape}" fill="url(#offTravelPinGlow)"/>` +
        '<circle cx="32" cy="31.8" r="17.6" fill="#ffffff"/>' +
        '<circle cx="32" cy="31.8" r="17.6" fill="none" stroke="#e2e8f0" stroke-width="1"/>' +
        '</svg>' +
        '<svg class="bus-marker-bus driver-off-marker-bus" viewBox="0 0 128 96" focusable="false"><use href="#i-bus-3d"></use></svg>' +
        '<span class="marker-heading" aria-hidden="true">' +
        '<svg class="marker-heading-arrow" viewBox="0 0 12 12" focusable="false">' +
        '<path d="M6 0.8 11.2 10.6 6 8.6 0.8 10.6Z"/>' +
        '</svg>' +
        '</span>' +
        '</span>' +
        '<span class="bus-marker-anchor driver-off-marker-anchor" aria-hidden="true"></span>' +
        '</div>',
      iconSize: [64, 88],
      iconAnchor: [32, 82],
      popupAnchor: [0, -114]
    });
  }

  function createDriverOffTravelPopup() {
    const card = el('div', 'popup-card driver-off-popup');
    const head = el('div', 'popup-head');
    const eyebrow = el('span', 'popup-eyebrow popup-eyebrow--slate');
    eyebrow.appendChild(iconSvg('locate'));
    eyebrow.appendChild(document.createTextNode(' OFF TRAVEL'));
    head.append(eyebrow, el('h3', 'popup-title', 'Your current location'));

    const description = el('p', 'popup-description');
    card.append(head, description);

    function update() {
      const plate = (state.user && state.user.busPlateNumber) || '';
      description.textContent = plate
        ? `Bus ${plate} is hidden from passengers while OFF TRAVEL. Switch ON TRAVEL to share it on the map.`
        : 'Save your bus plate number, then switch ON TRAVEL to share your bus with passengers.';
    }

    update();
    return { card, update };
  }

  function hideDriverOffTravelMarker() {
    if (driverDirectionTimer !== null) {
      window.clearTimeout(driverDirectionTimer);
      driverDirectionTimer = null;
    }
    if (state.driverOffMarker) {
      const layer = layers.driver || map;
      layer.removeLayer(state.driverOffMarker);
    }
    state.driverOffMarker = null;
    state.driverOffPopup = null;
  }

  // The OFF TRAVEL marker only receives location on demand (no continuous GPS
  // watch), so its direction arrow expires unless fresh movement keeps it alive.
  function applyDriverOffMarkerDirection() {
    if (driverDirectionTimer !== null) {
      window.clearTimeout(driverDirectionTimer);
      driverDirectionTimer = null;
    }
    const marker = state.driverOffMarker;
    const location = state.driverLocation;
    if (!marker || !location) return;
    const moving = location.moving === true;
    setMarkerDirection(marker, location.heading, moving);
    if (!moving) return;
    driverDirectionTimer = window.setTimeout(() => {
      driverDirectionTimer = null;
      if (state.driverLocation) {
        state.driverLocation.moving = false;
        state.driverLocation.heading = null;
      }
      if (state.driverOffMarker) setMarkerDirection(state.driverOffMarker, null, false);
    }, 6500);
  }

  function syncDriverOffTravelMarker() {
    const shouldShow = Boolean(
      state.user &&
      isDriver() &&
      !travel.active &&
      !travel.starting &&
      state.driverLocation
    );

    if (!shouldShow) {
      hideDriverOffTravelMarker();
      return;
    }

    const latlng = [state.driverLocation.lat, state.driverLocation.lng];
    if (!state.driverOffMarker) {
      const popup = createDriverOffTravelPopup();
      const marker = geo.marker(latlng, {
        icon: createDriverOffTravelIcon(),
        title: 'Your location — OFF TRAVEL',
        alt: 'Your location — OFF TRAVEL',
        zIndexOffset: 900,
        keyboard: true,
        riseOnHover: true
      });
      marker.bindPopup(geo.popup(popupOptions()).setContent(popup.card));
      marker.addTo(layers.driver || map);
      const markerEl = marker.getElement();
      if (markerEl) markerEl.setAttribute('aria-label', 'Your location — OFF TRAVEL');
      state.driverOffMarker = marker;
      state.driverOffPopup = popup;
      applyDriverOffMarkerDirection();
      return;
    }

    state.driverOffMarker.setLatLng(latlng);
    applyDriverOffMarkerDirection();
    if (state.driverOffPopup) state.driverOffPopup.update();
    if (state.driverOffMarker.isPopupOpen()) {
      const openPopup = state.driverOffMarker.getPopup();
      if (openPopup) openPopup.setLatLng(latlng);
    }
  }

  /* ------------------------------------------------------------------------
     Driver: start/end travel + GPS sharing
     ------------------------------------------------------------------------ */

  function stopWatching() {
    if (driverStabilizer) driverStabilizer.reset();
    if (travel.watchId !== null) {
      try {
        navigator.geolocation.clearWatch(travel.watchId);
      } catch (error) {
        // ignore
      }
      travel.watchId = null;
    }
    if (travel.heartbeatTimer !== null) {
      window.clearInterval(travel.heartbeatTimer);
      travel.heartbeatTimer = null;
    }
    if (travel.throttleTimer !== null) {
      window.clearTimeout(travel.throttleTimer);
      travel.throttleTimer = null;
    }
  }

  function stopTravelSession() {
    stopWatching();
    travel.active = false;
    travel.starting = false;
    travel.ending = false;
    travel.inFlight = false;
    travel.pendingFix = null;
    travel.lastFix = null;
    travel.stableFix = null;
    travel.fixAt = 0;
    travel.lastSentAt = 0;
    travel.error = '';
    driverHeadingTracker.reset();
    hideDriverOffTravelMarker();
    state.driverLocation = null;
  }

  function startWatching() {
    stopWatching();
    if (!travel.active || !('geolocation' in navigator)) return;
    try {
      travel.watchId = navigator.geolocation.watchPosition(handleWatchFix, handleWatchError, {
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 3000
      });
    } catch (error) {
      travel.watchId = null;
    }
    travel.heartbeatTimer = window.setInterval(() => {
      if (!travel.active || !travel.lastFix || travel.inFlight) return;
      if (Date.now() - travel.lastSentAt >= HEARTBEAT_MS) {
        pushLocation(travel.stableFix || travel.lastFix);
      }
    }, 3000);
  }

  function handleWatchFix(position) {
    if (!travel.active) return;
    let fix;
    try {
      fix = fixFromPosition(position);
    } catch (error) {
      return;
    }
    const stable = stabilizeFix(fix);
    travel.lastFix = fix; // raw fix keeps the true speed/accuracy for the facts panel
    travel.fixAt = Date.now();
    if (stable.accepted) {
      travel.stableFix = stable.fix;
      rememberDriverFix(stable.fix);
    }
    if (travel.error) travel.error = '';

    // Publish only real movement: stationary jitter is swallowed, so the bus
    // pin stays put. The heartbeat keeps a parked bus alive unchanged.
    if (stable.accepted && stable.moved) {
      const now = Date.now();
      const wait = THROTTLE_MS - (now - travel.lastSentAt);
      if (wait <= 0 && !travel.inFlight) {
        travel.pendingFix = null;
        pushLocation(travel.stableFix);
      } else {
        travel.pendingFix = travel.stableFix;
        if (travel.throttleTimer === null) {
          travel.throttleTimer = window.setTimeout(() => {
            travel.throttleTimer = null;
            if (!travel.active || travel.inFlight) return;
            const pending = travel.pendingFix || travel.stableFix;
            travel.pendingFix = null;
            if (pending) pushLocation(pending);
          }, Math.max(200, wait > 0 ? wait : 1200));
        }
      }
    }
    renderDriverView();
  }

  function handleWatchError(error) {
    if (!travel.active) return;
    const code = error && error.code;
    if (code === 1) {
      // Permission was revoked mid-trip: stop sharing so passengers are not shown stale data.
      showToast('Location access was lost, so travel has been stopped.', 'error');
      endTravel({ silent: true });
      return;
    }
    travel.error = `${geolocationError(error).message} Retrying…`;
    renderDriverView();
  }

  function handleTravelLost(error) {
    stopWatching();
    rememberDriverFix(travel.stableFix || travel.lastFix);
    travel.active = false;
    travel.pendingFix = null;
    travel.lastFix = null;
    travel.fixAt = 0;
    travel.error = error && error.status === 401
      ? 'Your session expired. Sign in again to keep sharing your bus.'
      : ((error && error.message) || 'Travel was ended.');
    if (state.user) {
      state.user.travelActive = false;
      renderDriverView();
      updateBusMarkers();
      centerOnDriverLocation();
    }
    showToast(travel.error, 'error');
    refreshBuses();
  }

  async function pushLocation(fix) {
    if (!travel.active || !fix || !state.user) return;
    if (travel.inFlight) {
      travel.pendingFix = fix;
      return;
    }
    travel.inFlight = true;
    travel.lastSentAt = Date.now();
    let failed = false;
    try {
      await Backend.sendLocation(fix);
    } catch (error) {
      if (error && (error.status === 401 || error.status === 409 || error.code === 'PERMISSION_DENIED')) {
        travel.inFlight = false;
        handleTravelLost(error);
        return;
      }
      failed = true;
    }
    travel.inFlight = false;
    if (failed) travel.pendingFix = travel.pendingFix || fix;

    if (travel.active && travel.pendingFix && travel.throttleTimer === null) {
      const delay = Math.max(200, 1800 - (Date.now() - travel.lastSentAt));
      travel.throttleTimer = window.setTimeout(() => {
        travel.throttleTimer = null;
        if (!travel.active || travel.inFlight) return;
        const pending = travel.pendingFix;
        travel.pendingFix = null;
        if (pending) pushLocation(pending);
      }, delay);
    }
    if (state.user && travel.active) renderDriverView();
  }

  async function startTravel() {
    if (!isDriver() || travel.active || travel.starting || travel.ending) return;
    if (!state.user.busPlateNumber) {
      setPlateError('Save your bus plate number before switching ON TRAVEL.');
      els.plateInput.focus();
      showToast('Save your bus plate number before switching ON TRAVEL.', 'error');
      return;
    }
    if (!isAgencyApproved(state.user)) {
      const gate = agencyGate(state.user);
      showToast(gate.text || 'Select a transportation agency and wait for approval before switching ON TRAVEL.', 'error');
      renderDriverView();
      return;
    }
    if (!ensureGeolocation()) return;

    travel.starting = true;
    travel.error = '';
    renderDriverView();

    try {
      const fix = await getCurrentFix();
      const stable = stabilizeFix(fix);
      const publishFix = stable.accepted ? stable.fix : fix;
      const updated = await Backend.setTravel(true, publishFix);
      if (!state.user) return;
      if (updated) state.user = updated;
      else state.user = { ...state.user, travelActive: true };
      travel.active = true;
      travel.starting = false;
      travel.lastFix = fix;
      travel.stableFix = publishFix;
      travel.fixAt = Date.now();
      rememberDriverFix(publishFix);
      travel.lastSentAt = Date.now(); // the start request already delivered this first fix
      travel.pendingFix = null;
      travel.error = '';
      startWatching();
      renderDriverView();
      showToast('ON TRAVEL. Passengers can now see your bus on the map.', 'success');
      refreshBuses();
    } catch (error) {
      travel.starting = false;
      travel.active = false;
      travel.error = (error && error.message) || 'Travel could not be started. Please try again.';
      renderDriverView();
      showToast(travel.error, 'error');
    }
  }

  async function endTravel({ silent = false } = {}) {
    if (!travel.active || travel.starting || travel.ending) return;
    travel.ending = true;
    stopWatching();
    rememberDriverFix(travel.lastFix);
    travel.active = false;
    travel.pendingFix = null;
    travel.lastFix = null;
    travel.fixAt = 0;
    if (state.user) {
      state.user.travelActive = false;
      renderDriverView();
      updateBusMarkers();
      centerOnDriverLocation();
    }
    try {
      const updated = await Backend.setTravel(false);
      if (updated && state.user) state.user = updated;
      travel.error = '';
      if (!silent) showToast('OFF TRAVEL. Your bus is now hidden from passengers.', 'success');
    } catch (error) {
      if (!silent) {
        showToast(
          (error && error.message) || 'Could not reach the server to end travel. Your bus goes offline automatically after two minutes without updates.',
          'error'
        );
      }
    } finally {
      travel.ending = false;
      if (state.user && isDriver()) {
        if (!travel.active) travel.error = travel.error || '';
        renderDriverView();
        refreshBuses();
      }
    }
  }

  function resumeTravel() {
    if (!isDriver() || travel.active || travel.starting) return;
    if (!isAgencyApproved(state.user)) {
      // Approval was revoked or removed before this dashboard opened: make
      // sure the account is not left flagged as travelling.
      if (state.user) state.user.travelActive = false;
      try {
        const pending = Backend.setTravel(false);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (error) {
        // The backend also blocks location updates without approval.
      }
      renderDriverView();
      return;
    }
    travel.active = true;
    travel.error = '';
    renderDriverView();
    startWatching();
    getCurrentFix()
      .then((fix) => {
        if (!travel.active) return;
        const stable = stabilizeFix(fix);
        travel.lastFix = fix;
        travel.fixAt = Date.now();
        travel.stableFix = stable.accepted ? stable.fix : fix;
        rememberDriverFix(travel.stableFix);
        pushLocation(travel.stableFix);
        renderDriverView();
      })
      .catch((error) => {
        if (!travel.active) return;
        travel.error = `${error.message} Retrying…`;
        renderDriverView();
      });
  }

  /* ------------------------------------------------------------------------
     Driver dashboard: profile (name, plate) + travel status rendering
     ------------------------------------------------------------------------ */

  function setNameError(message) {
    if (!els.nameError) return;
    const hasError = Boolean(message);
    els.nameError.textContent = message || '';
    els.nameError.hidden = !hasError;
    if (els.nameCard) els.nameCard.classList.toggle('has-error', hasError);
    if (els.nameInput) els.nameInput.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function hideNameError() {
    setNameError('');
  }

  function setSaveStatus(kind, status) {
    const isName = kind === 'name';
    const shell = isName ? els.nameInputShell : els.plateInputShell;
    const label = isName ? els.nameSaveStatus : els.plateSaveStatus;
    const text = isName ? els.nameSaveStatusText : els.plateSaveStatusText;
    const timerKey = isName ? 'nameStatusTimer' : 'plateStatusTimer';
    if (state[timerKey]) {
      window.clearTimeout(state[timerKey]);
      state[timerKey] = null;
    }
    const next = status === 'saving' || status === 'saved' ? status : '';
    if (shell) {
      shell.classList.toggle('is-saving', next === 'saving');
      shell.classList.toggle('is-saved', next === 'saved');
    }
    if (label) {
      label.dataset.state = next || 'idle';
      label.hidden = !next;
    }
    if (text) {
      text.textContent = next === 'saving' ? 'Saving…' : next === 'saved' ? 'Saved' : '';
    }
    if (next === 'saved') {
      state[timerKey] = window.setTimeout(() => {
        state[timerKey] = null;
        setSaveStatus(kind, '');
      }, 1600);
    }
  }

  function updateNameControls() {
    if (!els.nameInput || !els.nameSave) return;
    const current = normalizeName(els.nameInput.value);
    const saved = (state.user && state.user.name) || '';
    els.nameInput.disabled = state.nameSaving;
    els.nameSave.disabled = state.nameSaving || !current || current === saved;
    els.nameSave.setAttribute('aria-busy', state.nameSaving ? 'true' : 'false');
  }

  function setPlateError(message) {
    if (!els.plateError) return;
    const hasError = Boolean(message);
    els.plateError.textContent = message || '';
    els.plateError.hidden = !hasError;
    if (els.plateCard) els.plateCard.classList.toggle('has-error', hasError);
    els.plateInput.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function hidePlateError() {
    setPlateError('');
  }

  function updatePlateControls() {
    if (!els.plateInput || !els.plateSave) return;
    const locked = Boolean(travel.active || travel.starting || travel.ending);
    const current = normalizePlate(els.plateInput.value);
    const saved = (state.user && state.user.busPlateNumber) || '';
    els.plateInput.disabled = locked;
    if (els.plateRow) els.plateRow.classList.toggle('is-locked', locked);
    els.plateSave.disabled = locked || state.plateSaving || !current || current === saved;
    els.plateSave.setAttribute('aria-busy', state.plateSaving ? 'true' : 'false');
  }

  function setAgencyError(message) {
    if (!els.agencyError) return;
    const hasError = Boolean(message);
    els.agencyError.textContent = message || '';
    els.agencyError.hidden = !hasError;
    if (els.agencyCard) els.agencyCard.classList.toggle('has-error', hasError);
    if (els.agencySelect) els.agencySelect.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function hideAgencyError() {
    setAgencyError('');
  }

  function renderAgencyCard() {
    if (!els.agencyCard || !els.agencyForm || !isDriver()) return;
    const user = state.user;
    const draft = state.agencyDraftId || (user.agencyId || '');
    const list = state.agencies.slice();
    const loading = state.agenciesLoading && !state.agenciesLoaded;
    const locked = Boolean(travel.active || travel.starting || travel.ending);
    const status = user.agencyId ? normalizeAgencyStatus(user.agencyApprovalStatus) : 'none';
    const missingFromDirectory = Boolean(
      user.agencyId &&
      state.agenciesLoaded &&
      !list.some((agency) => agency.id === user.agencyId)
    );

    let badgeState = 'none';
    let badgeText = 'Not selected';
    if (user.agencyId) {
      if (!user.agencyName || missingFromDirectory) {
        badgeState = 'unavailable';
        badgeText = 'Unavailable';
      } else if (status === 'approved') {
        badgeState = 'approved';
        badgeText = 'Approved';
      } else if (status === 'pending') {
        badgeState = 'pending';
        badgeText = 'Pending approval';
      } else if (status === 'rejected') {
        badgeState = 'rejected';
        badgeText = 'Rejected';
      } else {
        badgeState = 'pending';
        badgeText = 'Approval needed';
      }
    }
    if (els.agencyBadge) {
      els.agencyBadge.dataset.state = badgeState;
      els.agencyBadge.textContent = badgeText;
    }
    els.agencyCard.dataset.state = badgeState;

    let hint = '';
    if (state.agenciesError && !state.agenciesLoaded) {
      hint = state.agenciesError;
    } else if (!state.agenciesLoaded && loading) {
      hint = 'Loading registered transportation agencies…';
    } else if (user.agencyId && missingFromDirectory) {
      hint = 'Your selected transportation agency is no longer available. Choose another agency and wait for approval.';
    } else if (status === 'approved' && isAgencyApproved(user)) {
      hint = draft && draft !== user.agencyId
        ? `Approved by ${user.agencyName}. Choosing another agency requires a new approval.`
        : `Approved by ${user.agencyName}. You can switch ON TRAVEL.`;
    } else if (user.agencyId && user.agencyName) {
      hint = agencyGate(user).text;
    } else if (state.agenciesLoaded && !list.length) {
      hint = 'No transportation agencies are registered yet. Ask an administrator to set up an agency profile.';
    } else {
      hint = 'Choose the transportation agency that will approve your driver account.';
    }
    if (els.agencyHint) els.agencyHint.textContent = hint;

    if (els.agencySelect) {
      const placeholderText = loading
        ? 'Loading agencies…'
        : (state.agenciesError && !state.agenciesLoaded
          ? 'Could not load agencies — retry'
          : (list.length ? 'Select a transportation agency' : 'No agencies available yet'));
      const missingDraft = Boolean(
        state.agenciesLoaded &&
        draft &&
        !list.some((agency) => agency.id === draft)
      );
      const missingText = missingDraft ? `${user.agencyName || 'Selected agency'} (unavailable)` : '';
      const optionKey = `${placeholderText}|${list.map((agency) => `${agency.id}:${agency.agencyName}`).join(',')}|${missingDraft ? `${draft}:${missingText}` : ''}`;
      if (state.agencyOptionsKey !== optionKey) {
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = placeholderText;
        const options = [placeholder];
        list.forEach((agency) => {
          const option = document.createElement('option');
          option.value = agency.id;
          option.textContent = agency.agencyName;
          options.push(option);
        });
        if (missingDraft) {
          const missingOption = document.createElement('option');
          missingOption.value = draft;
          missingOption.textContent = missingText;
          options.push(missingOption);
        }
        els.agencySelect.replaceChildren(...options);
        state.agencyOptionsKey = optionKey;
      }
      if (els.agencySelect.value !== draft) els.agencySelect.value = draft;
      const hasOptions = list.length > 0;
      els.agencySelect.disabled = locked || state.agencySaving || loading || !hasOptions;
      els.agencySelect.setAttribute('aria-busy', state.agenciesLoading ? 'true' : 'false');
    }

    const selectedAgency = list.find((agency) => agency.id === draft) ||
      (draft && draft === user.agencyId && user.agencyLogo ? { agencyLogo: user.agencyLogo } : null);
    const logo = selectedAgency && selectedAgency.agencyLogo ? selectedAgency.agencyLogo : '';
    if (els.agencySelectLogoImg) {
      if (logo) {
        els.agencySelectLogoImg.src = logo;
        els.agencySelectLogoImg.alt = '';
        els.agencySelectLogoImg.hidden = false;
      } else {
        els.agencySelectLogoImg.removeAttribute('src');
        els.agencySelectLogoImg.hidden = true;
      }
    }
    if (els.agencySelectLogo) els.agencySelectLogo.hidden = !logo;
    if (els.agencySelectIcon) els.agencySelectIcon.hidden = Boolean(logo);

    const sameAsSaved = Boolean(draft && draft === (user.agencyId || ''));
    const draftAvailable = list.some((agency) => agency.id === draft);
    const approvedCurrent = sameAsSaved && isAgencyApproved(user);
    const pendingCurrent = sameAsSaved && Boolean(user.agencyId) && status === 'pending';
    const rejectedCurrent = sameAsSaved && Boolean(user.agencyId) && status === 'rejected';
    const canRequest = Boolean(draft) && draftAvailable && !locked && !state.agencySaving && !approvedCurrent && !pendingCurrent;

    if (els.agencySave) {
      els.agencySave.disabled = !canRequest;
      els.agencySave.classList.toggle('is-loading', state.agencySaving);
      els.agencySave.setAttribute('aria-busy', state.agencySaving ? 'true' : 'false');
      els.agencySave.title = approvedCurrent
        ? 'Already approved by this agency'
        : pendingCurrent
          ? 'Waiting for agency approval'
          : '';
    }
    if (els.agencySaveLabel) {
      let label = 'Request approval';
      if (state.agencySaving) label = 'Sending…';
      else if (approvedCurrent) label = 'Approved';
      else if (pendingCurrent) label = 'Pending';
      else if (rejectedCurrent) label = 'Request again';
      els.agencySaveLabel.textContent = label;
    }
  }

  async function loadAgencies({ force = false } = {}) {
    if (!isDriver() || !state.user || state.agenciesLoading) return;
    if (!force && state.agenciesLoaded && Date.now() - state.agenciesFetchedAt < 15000) return;
    state.agenciesLoading = true;
    if (els.agencySelect && !state.agenciesLoaded) els.agencySelect.setAttribute('aria-busy', 'true');
    try {
      const list = await Backend.getAgencies();
      if (!state.user || !isDriver()) return;
      state.agencies = (Array.isArray(list) ? list : [])
        .map((agency) => ({
          id: String((agency && agency.id) || '').trim(),
          agencyName: String((agency && agency.agencyName) || '').trim(),
          agencyLogo: agency && typeof agency.agencyLogo === 'string' ? agency.agencyLogo : null
        }))
        .filter((agency) => agency.id && agency.agencyName);
      state.agenciesLoaded = true;
      state.agenciesFetchedAt = Date.now();
      state.agenciesError = '';
    } catch (error) {
      state.agenciesError = (error && error.message) || 'Could not load transportation agencies. Check your connection and try again.';
    } finally {
      state.agenciesLoading = false;
      if (state.user && isDriver()) renderAgencyCard();
    }
  }

  async function refreshDriverAgencyState({ force = false, silent = false } = {}) {
    if (!isDriver() || !state.user || typeof Backend.me !== 'function') return;
    if (!force && Date.now() - state.driverStatusFetchedAt < 4000) return;
    state.driverStatusFetchedAt = Date.now();
    let fresh = null;
    try {
      fresh = await Backend.me();
    } catch (error) {
      return;
    }
    if (!state.user || !fresh || !isDriver()) return;
    const previous = state.user;
    const previousStatus = normalizeAgencyStatus(previous.agencyApprovalStatus);
    const nextStatus = normalizeAgencyStatus(fresh.agencyApprovalStatus);
    const changed = (previous.agencyId || null) !== (fresh.agencyId || null) ||
      previous.agencyName !== fresh.agencyName ||
      previous.agencyApprovalStatus !== fresh.agencyApprovalStatus ||
      previous.agencyRequestedAt !== fresh.agencyRequestedAt ||
      previous.agencyReviewedAt !== fresh.agencyReviewedAt ||
      (previous.name || '') !== (fresh.name || '') ||
      (previous.busPlateNumber || null) !== (fresh.busPlateNumber || null);
    if (!changed) return;
    state.user = { ...previous, ...fresh };
    if (state.agencyDraftId === (previous.agencyId || '') || !state.agencyDraftId) {
      state.agencyDraftId = state.user.agencyId || '';
    }
    const approvedNow = isAgencyApproved(state.user);
    if (travel.active && !approvedNow) {
      const message = 'Your agency approval is no longer active, so ON TRAVEL has been stopped.';
      travel.error = message;
      handleTravelLost({ status: 409, message });
      try {
        await Backend.setTravel(false);
      } catch (error) {
        // The server has already ended travel or the next heartbeat will.
      }
      return;
    }
    renderRoleViews();
    if ((previous.agencyId || '') !== (state.user.agencyId || '')) loadAgencies({ force: true });
    if (!travel.active && nextStatus === 'approved' && approvedNow) travel.error = '';
    if (!silent) {
      if (previousStatus !== 'approved' && nextStatus === 'approved' && approvedNow) {
        showToast(`${state.user.agencyName || 'Your transportation agency'} approved your driver account. You can switch ON TRAVEL.`, 'success');
      } else if (previousStatus !== 'rejected' && nextStatus === 'rejected') {
        showToast(`${state.user.agencyName || 'Your transportation agency'} rejected your driver request.`, 'error');
      }
    }
  }

  async function handleAgencySubmit(event) {
    event.preventDefault();
    if (!isDriver() || state.agencySaving) return;
    const agencyId = els.agencySelect ? els.agencySelect.value : '';
    if (!agencyId) {
      setAgencyError('Select a transportation agency.');
      if (els.agencySelect) els.agencySelect.focus();
      return;
    }
    if (travel.active || travel.starting || travel.ending) {
      setAgencyError('Switch OFF TRAVEL before changing your transportation agency.');
      return;
    }
    const user = state.user;
    const sameAgency = user.agencyId === agencyId;
    const status = normalizeAgencyStatus(user.agencyApprovalStatus);
    if (sameAgency && (status === 'approved' || status === 'pending')) return;
    const chosen = state.agencies.find((agency) => agency.id === agencyId);
    if (!chosen) {
      setAgencyError('That transportation agency is not available. Choose another agency.');
      return;
    }
    hideAgencyError();
    state.agencySaving = true;
    state.agencyDraftId = agencyId;
    renderAgencyCard();
    let failed = false;
    try {
      const updated = await Backend.setDriverAgency(agencyId);
      if (!state.user) return;
      state.user = updated || {
        ...state.user,
        agencyId: chosen.id,
        agencyName: chosen.agencyName,
        agencyLogo: chosen.agencyLogo || null,
        agencyApprovalStatus: 'pending',
        agencyRequestedAt: Date.now(),
        agencyReviewedAt: null
      };
      state.agencyDraftId = state.user.agencyId || agencyId;
      travel.error = '';
      const nextStatus = normalizeAgencyStatus(state.user.agencyApprovalStatus);
      if (nextStatus === 'pending') {
        showToast(`Approval requested from ${state.user.agencyName || chosen.agencyName}. ON TRAVEL unlocks once your agency approves you.`, 'success');
      } else if (nextStatus === 'approved') {
        showToast(`Approved by ${state.user.agencyName || chosen.agencyName}. You can switch ON TRAVEL.`, 'success');
      }
      applyUser(state.user);
    } catch (error) {
      failed = true;
      setAgencyError((error && error.message) || 'Could not send your agency request. Please try again.');
      if (error && error.code === 'AGENCY_NOT_FOUND') loadAgencies({ force: true });
    } finally {
      state.agencySaving = false;
      if (state.user) {
        renderDriverView();
        if (failed && els.agencySave) els.agencySave.focus();
      }
    }
  }

  function renderDriverView() {
    if (!isDriver()) return;
    const user = state.user;

    els.driverName.textContent = user.name || user.email;
    els.driverEmail.textContent = user.email;

    if (els.nameInput && document.activeElement !== els.nameInput) {
      els.nameInput.value = user.name || '';
    }
    updateNameControls();

    if (els.plateInput && document.activeElement !== els.plateInput) {
      els.plateInput.value = user.busPlateNumber || '';
    }
    updatePlateControls();
    renderAgencyCard();

    const gate = agencyGate(user);
    const approved = isAgencyApproved(user);
    let stateName = 'idle';
    let title = 'OFF TRAVEL';
    let text = 'Save your bus plate number, then switch ON TRAVEL when you begin your route.';

    if (travel.starting) {
      stateName = 'starting';
      title = 'Switching ON TRAVEL…';
      text = 'Requesting your device location. Allow the browser prompt if it appears.';
    } else if (travel.active) {
      stateName = 'live';
      title = 'ON TRAVEL';
      text = travel.error || `Sharing live GPS. Passengers can see Bus ${user.busPlateNumber || ''} on the map.`;
    } else if (travel.ending) {
      stateName = 'starting';
      title = 'Switching OFF TRAVEL…';
      text = 'Updating your status for passengers.';
    } else if (travel.error) {
      stateName = 'error';
      title = 'Sharing stopped';
      text = travel.error;
    } else if (!user.busPlateNumber) {
      text = 'Save your bus plate number, then switch ON TRAVEL when you begin your route.';
    } else if (!approved) {
      text = gate.text;
    } else {
      text = `Bus ${user.busPlateNumber} is ready. Switch ON TRAVEL to show it on the passenger map.`;
    }

    els.travelStatus.dataset.state = stateName;
    els.travelTitle.textContent = title;
    els.travelText.textContent = text;

    const showFacts = travel.active && Boolean(travel.lastFix);
    els.travelFacts.hidden = !showFacts;
    if (showFacts) {
      const fix = travel.lastFix;
      els.travelSpeed.textContent = formatSpeed(fix.speed);
      els.travelAccuracy.textContent = formatAccuracy(fix.accuracy);
      els.travelUpdated.textContent = formatRelative(travel.fixAt);
      els.travelPosition.textContent = formatCoords(travel.stableFix || fix);
    }

    const button = els.travelToggle;
    const isOn = travel.active && !travel.ending;
    const busy = travel.starting || travel.ending;
    button.classList.toggle('is-on', isOn);
    button.classList.toggle('is-loading', busy);
    button.setAttribute('aria-checked', isOn ? 'true' : 'false');
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    button.disabled = busy || (!travel.active && (!user.busPlateNumber || !approved));
    if (els.travelToggleLabel) {
      els.travelToggleLabel.textContent = travel.starting
        ? 'Switching ON…'
        : travel.ending
          ? 'Switching OFF…'
          : isOn ? 'ON TRAVEL' : 'OFF TRAVEL';
    }
    let toggleHint = 'Toggle on when you start your route';
    if (!travel.active && !user.busPlateNumber) toggleHint = 'Save your bus plate number first';
    else if (!travel.active && !approved) toggleHint = gate.hint || 'Agency approval required';
    else if (travel.starting) toggleHint = 'Requesting GPS access from this device';
    else if (travel.ending) toggleHint = 'Updating your status for passengers';
    else if (isOn) toggleHint = 'Passengers can see your bus on the map';
    if (els.travelToggleHint) els.travelToggleHint.textContent = toggleHint;
    button.title = !travel.active && (!user.busPlateNumber || !approved) ? toggleHint : '';
    syncDriverOffTravelMarker();
  }

  async function handleNameSubmit(event) {
    event.preventDefault();
    if (!isDriver() || state.nameSaving) return;
    const name = normalizeName(els.nameInput.value);
    if (name.length < 2 || name.length > 60) {
      setNameError('Enter your full name (2–60 characters).');
      els.nameInput.focus();
      return;
    }
    if (state.user.name === name) {
      hideNameError();
      els.nameInput.value = name;
      return;
    }

    hideNameError();
    state.nameSaving = true;
    els.nameInput.value = name;
    setSaveStatus('name', 'saving');
    updateNameControls();
    let failed = false;
    try {
      const updated = await Backend.setName(name);
      if (!state.user) {
        setSaveStatus('name', '');
        return;
      }
      state.user = updated || { ...state.user, name };
      applyUser(state.user);
      els.nameInput.value = state.user.name || name;
      setSaveStatus('name', 'saved');
      refreshBuses();
    } catch (error) {
      failed = true;
      setSaveStatus('name', '');
      setNameError((error && error.message) || 'Could not update your full name. Please try again.');
    } finally {
      state.nameSaving = false;
      if (state.user) {
        updateNameControls();
        // Keep the typed value on screen so the driver can retry.
        if (failed && els.nameInput) els.nameInput.focus();
        renderDriverView();
      }
    }
  }

  async function handlePlateSubmit(event) {
    event.preventDefault();
    if (!isDriver() || state.plateSaving) return;
    if (travel.active || travel.starting || travel.ending) {
      setPlateError('Switch OFF TRAVEL before changing the bus plate number.');
      return;
    }
    const plate = normalizePlate(els.plateInput.value);
    if (!PLATE_RE.test(plate) || (plate.match(/[A-Z0-9]/g) || []).length < 3) {
      setPlateError('Enter a valid bus plate number (4–15 letters, numbers, spaces or hyphens).');
      els.plateInput.focus();
      return;
    }
    if (state.user.busPlateNumber === plate) {
      hidePlateError();
      els.plateInput.value = plate;
      return;
    }

    hidePlateError();
    state.plateSaving = true;
    setSaveStatus('plate', 'saving');
    updatePlateControls();
    try {
      const updated = await Backend.setBusPlate(plate);
      if (!state.user) {
        setSaveStatus('plate', '');
        return;
      }
      state.user = updated || { ...state.user, busPlateNumber: plate };
      els.plateInput.value = state.user.busPlateNumber || plate;
      setSaveStatus('plate', 'saved');
      refreshBuses();
    } catch (error) {
      setSaveStatus('plate', '');
      setPlateError((error && error.message) || 'Could not save the bus plate number. Please try again.');
    } finally {
      state.plateSaving = false;
      if (state.user) renderDriverView();
    }
  }

  /* ------------------------------------------------------------------------
     Panel open/close + sign out
     ------------------------------------------------------------------------ */

  function openPanel() {
    if (!state.user || state.panelOpen) return;
    bridge.hideTopResults();
    bridge.clearMode();
    if (document.body.classList.contains('directions-open')) bridge.closeDirections();

    state.panelOpen = true;
    els.panel.classList.add('is-open');
    els.panel.setAttribute('aria-hidden', 'false');
    els.panel.removeAttribute('inert');
    document.body.classList.add('tracking-open');
    els.accountChip.classList.add('is-active');
    els.accountChip.setAttribute('aria-expanded', 'true');
    els.busesBtn.classList.add('is-active');
    els.busesBtn.setAttribute('aria-pressed', 'true');
    bridge.refreshPanelLayout();

    renderRoleViews();
    refreshBuses();
    // Locate after the panel has its final size so the signed-in user's fresh
    // real-time GPS fix settles in the visible map area above the bottom sheet.
    if (typeof bridge.autoLocateUser === 'function') {
      bridge.autoLocateUser({ force: true });
    }
  }

  function closePanel() {
    if (!state.panelOpen) return;
    state.panelOpen = false;
    els.panel.classList.remove('is-open');
    els.panel.setAttribute('aria-hidden', 'true');
    els.panel.setAttribute('inert', '');
    document.body.classList.remove('tracking-open');
    els.accountChip.classList.remove('is-active');
    els.accountChip.setAttribute('aria-expanded', 'false');
    els.busesBtn.classList.remove('is-active');
    els.busesBtn.setAttribute('aria-pressed', 'false');
    bridge.refreshPanelLayout();
  }

  function togglePanel() {
    if (!state.user) return;
    if (state.panelOpen) closePanel();
    else openPanel();
  }

  async function signOut() {
    if (!state.user || els.signOutBtn.disabled) return;
    els.signOutBtn.disabled = true;
    stopTravelSession();
    stopLiveUpdates();
    try {
      await Backend.logout();
    } catch (error) {
      // Signing out locally still succeeds when the server is unreachable.
    }
    rememberRoleHint('guest');
    window.location.replace('index.html');
  }

  /* ------------------------------------------------------------------------
     Event wiring
     ------------------------------------------------------------------------ */

  if (typeof bridge.onUserLocation === 'function') {
    bridge.onUserLocation((detail) => {
      if (!state.user) return;
      if (isDriver()) {
        rememberDriverFix(detail);
        syncDriverOffTravelMarker();
        return;
      }
      handlePassengerLocation(detail);
    });
  }
  if (typeof bridge.onUserLocationError === 'function') {
    bridge.onUserLocationError((detail) => {
      if (!state.user) return;
      if (isPassenger()) handlePassengerLocationError(detail);
    });
  }
  els.accountChip.addEventListener('click', togglePanel);
  els.busesBtn.addEventListener('click', togglePanel);
  els.panelClose.addEventListener('click', closePanel);
  if (els.busesRefresh) els.busesRefresh.addEventListener('click', () => refreshBuses({ manual: true }));
  if (els.busesEmptyRefresh) els.busesEmptyRefresh.addEventListener('click', () => refreshBuses({ manual: true }));
  els.busesList.addEventListener('click', handleBusListClick);
  els.signOutBtn.addEventListener('click', signOut);

  if (els.agencyForm) els.agencyForm.addEventListener('submit', handleAgencySubmit);
  if (els.agencySelect) {
    els.agencySelect.addEventListener('change', () => {
      state.agencyDraftId = els.agencySelect.value || '';
      hideAgencyError();
      renderAgencyCard();
    });
  }

  if (els.nameForm) els.nameForm.addEventListener('submit', handleNameSubmit);
  if (els.nameInput) {
    els.nameInput.addEventListener('input', () => {
      hideNameError();
      setSaveStatus('name', '');
      updateNameControls();
    });
    els.nameInput.addEventListener('blur', () => {
      const normalized = normalizeName(els.nameInput.value);
      if (els.nameInput.value !== normalized) els.nameInput.value = normalized;
      updateNameControls();
    });
  }
  if (els.plateForm) els.plateForm.addEventListener('submit', handlePlateSubmit);
  if (els.plateInput) {
    els.plateInput.addEventListener('input', () => {
      hidePlateError();
      setSaveStatus('plate', '');
      updatePlateControls();
    });
  }
  if (els.travelPosition) els.travelPosition.classList.add('mono');
  els.travelToggle.addEventListener('click', () => {
    if (travel.active) endTravel();
    else startTravel();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !state.user) return;
    refreshBuses();
    if (isDriver()) {
      loadAgencies({ force: true });
      refreshDriverAgencyState({ force: true, silent: true });
    }
    if (isDriver() && travel.active && travel.lastFix && Date.now() - travel.lastSentAt >= HEARTBEAT_MS) {
      pushLocation(travel.lastFix);
    }
  });

  window.addEventListener('online', () => {
    if (state.user) refreshBuses();
  });

  // Leaving the page ends travel so the bus does not linger as "live".
  window.addEventListener('pagehide', () => {
    if (!isDriver() || !travel.active) return;
    const mode = Backend.getMode();
    if (mode === 'server') {
      if (typeof navigator.sendBeacon !== 'function') return;
      try {
        const blob = new Blob([JSON.stringify({ active: false })], { type: 'application/json' });
        navigator.sendBeacon('api/driver/travel', blob);
      } catch (error) {
        // The server also retires buses that stop sending location updates.
      }
      return;
    }
    if (mode === 'firebase') {
      // Firebase also runs the onDisconnect handlers registered when travel
      // started, so the bus goes offline even if this request does not finish.
      try {
        const pending = Backend.setTravel(false);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (error) {
        // Passengers ignore buses that stop sending updates for two minutes.
      }
    }
  });

  // Debug / integration handle (mirrors window.__WM_DEBUG__ from app.js).
  window.WaypointTracking = {
    openPanel,
    closePanel,
    refreshBuses,
    getState: () => ({
      mode: Backend.getMode(),
      user: state.user,
      buses: state.buses.slice(),
      drivers: state.drivers.slice(),
      panelOpen: state.panelOpen,
      driverLocation: state.driverLocation ? { ...state.driverLocation } : null,
      offTravelMarker: Boolean(state.driverOffMarker),
      passengerLocation: state.passengerLocation ? { ...state.passengerLocation } : null,
      passengerLocationError: state.passengerLocationError ? { ...state.passengerLocationError } : null,
      travel: {
        active: travel.active,
        starting: travel.starting,
        ending: travel.ending,
        error: travel.error,
        lastFix: travel.lastFix ? { ...travel.lastFix } : null,
        lastSentAt: travel.lastSentAt
      }
    })
  };

  /* ------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */

  function readFlash() {
    try {
      const message = window.sessionStorage.getItem('waypoint.flash');
      if (message) window.sessionStorage.removeItem('waypoint.flash');
      return message;
    } catch (error) {
      return '';
    }
  }

  function stripWelcomeParam() {
    const params = new URLSearchParams(window.location.search);
    params.delete('welcome');
    const query = params.toString();
    try {
      window.history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : ''));
    } catch (error) {
      // History API can be restricted in sandboxed previews; harmless.
    }
  }

  async function boot() {
    try {
      await Backend.init();
    } catch (error) {
      // Requests will surface a friendly error if the backend is unreachable.
    }

    let user = null;
    try {
      user = await Backend.me();
    } catch (error) {
      user = null;
    }

    // Administrators have no map. Redirect before applying the session or
    // starting live updates / location work.
    if (user && user.role === 'admin') {
      rememberRoleHint('admin');
      window.location.replace('pages/admin.html');
      return;
    }

    applyUser(user);

    const params = new URLSearchParams(window.location.search);
    const hasWelcome = params.has('welcome');
    const hash = window.location.hash;
    const deepLink = hasWelcome || hash === '#driver' || hash === '#live';

    if (!user) {
      if (hasWelcome) stripWelcomeParam();
      return;
    }

    startLiveUpdates();
    // Auto-locate the signed-in passenger or driver immediately after login
    // (including the post-auth redirect back to the map with ?welcome=1) and
    // center on their fresh GPS fix at street-level zoom.
    if (typeof bridge.autoLocateUser === 'function') bridge.autoLocateUser();
    if (isDriver() && user.travelActive && !travel.active) resumeTravel();

    if (deepLink) {
      if (hash === '#driver' || hash === '#live') {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (error) {
          // ignore
        }
      }
      if (hasWelcome) stripWelcomeParam();
      window.setTimeout(() => {
        if (!state.user) return;
        openPanel();
        if (isDriver()) {
          if (!isAgencyApproved(user)) {
            showToast(
              user.busPlateNumber
                ? agencyGate(user).text
                : 'Set your bus plate number, choose a transportation agency, and wait for approval before switching ON TRAVEL.',
              'info'
            );
          } else {
            showToast(
              user.busPlateNumber
                ? `Driver dashboard ready for Bus ${user.busPlateNumber}. Switch ON TRAVEL when you begin your route.`
                : 'Set your bus plate number, then switch ON TRAVEL when you are ready.',
              user.busPlateNumber ? 'success' : 'info'
            );
          }
        } else {
          showToast(`Signed in as ${user.name || user.email}. Tracking live buses.`, 'success');
        }
      }, 380);
    }

    const flash = readFlash();
    if (flash) window.setTimeout(() => showToast(flash, 'error'), 1400);
  }

  boot();
})();

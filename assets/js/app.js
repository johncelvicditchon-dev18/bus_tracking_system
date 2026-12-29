/* ==========================================================================
   Waypoint Maps
   Leaflet + MapLibre satellite hybrid (Esri World Imagery with live
   OpenFreeMap / OpenStreetMap roads, labels and POI markers) and street map,
   Nominatim geocoding, OSRM driving routes, and the OpenStreetMap tree overlay.
   ========================================================================== */

(() => {
  'use strict';

  const CONFIG = Object.freeze({
    defaultCenter: [13.58, 121.8], // Philippines overview fallback only — the exact initial framing is fitted on load
    defaultZoom: 5, // Philippines-wide fallback zoom; the initial view is fitted to the viewport
    landingCenter: [8.0611, 123.7517], // Tangub City backdrop shown blurred behind the guest landing card
    landingZoom: 15.75, // Leaflet zoom of the old city-scale landing backdrop (smaller screens start 0.5 wider)
    userLocationZoom: 18, // Leaflet zoom 18 = map zoom 17 — used by the explicit Center on Me action
    defaultBasemap: 'satellite', // 'satellite' = Esri imagery + OpenStreetMap overlay, 'map' = OpenFreeMap streets
    vectorStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
    vectorAttribution:
      '<a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> &copy; ' +
      '<a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> Data from ' +
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    satelliteTileUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    satelliteAttribution:
      'Imagery &copy; <a href="https://www.esri.com/" target="_blank" rel="noopener noreferrer">Esri</a>, Vantor, Earthstar Geographics, and the GIS User Community &middot; ' +
      '<a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> &copy; ' +
      '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> Data from ' +
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileAppId: 'WaypointMaps/1.0 (standalone map page)',
    tileAttribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    overpassUrl: 'https://overpass-api.de/api/interpreter',
    treeMinZoom: 16.5, // Leaflet zoom >= 16.5 (map zoom 15.5) shows the street-mode tree overlay
    treeLimit: 400,
    nominatimUrl: 'https://nominatim.openstreetmap.org/search',
    osrmUrl: 'https://router.project-osrm.org/route/v1/driving',
    geocodeMinIntervalMs: 1100
  });

  // The whole map experience is scoped to the Philippines. The land box is
  // fitted on load; the larger pan box provides a small amount of surrounding
  // sea/neighbour buffer at closer zooms. At country-wide zoom levels the
  // viewport is wider than the pan box, so the center is clamped to a compact
  // range around the archipelago instead of being locked to a single point.
  const PH_VIEW = Object.freeze({
    land: Object.freeze({ south: 4.2, west: 116.6, north: 21.4, east: 127.0 }),
    pan: Object.freeze({ south: 1.8, west: 113.8, north: 24.8, east: 130.2 }),
    slackLat: 3.5,
    slackLng: 3.0,
    softBandLat: 2.4,
    softBandLng: 2.0,
    initialGap: Object.freeze({ top: 14, bottom: 22, side: 16, mobileBottom: 18, mobileSide: 12 })
  });

  const COLORS = Object.freeze({
    search: '#2563eb',
    pin: '#e5484d',
    origin: '#0f9d76',
    destination: '#e5484d'
  });

  const $ = (selector, root = document) => root.querySelector(selector);

  const els = {
    map: $('#map'),
    mapLoading: $('#map-loading'),
    topDock: $('.top-dock'),
    searchWrap: $('#search-wrap'),
    searchForm: $('#search-form'),
    searchSubmit: $('#search-submit'),
    searchInput: $('#search-input'),
    searchClear: $('#search-clear'),
    searchResults: $('#search-results'),
    basemapSwitch: $('#basemap-switch'),
    basemapSatellite: $('#basemap-satellite'),
    basemapStreet: $('#basemap-street'),
    directionsToggle: $('#directions-toggle'),
    locateBtn: $('#locate-btn'),
    pinBtn: $('#pin-btn'),
    zoomIn: $('#zoom-in'),
    zoomOut: $('#zoom-out'),
    zoomDistance: $('#zoom-distance'),
    hint: $('#map-hint'),
    hintIcon: $('#map-hint-icon'),
    hintText: $('#map-hint-text'),
    hintCancel: $('#hint-cancel'),
    toast: $('#toast'),
    toastIcon: $('#toast-icon'),
    toastMessage: $('#toast-message'),
    toastClose: $('#toast-close'),
    panel: $('#directions-panel'),
    directionsClose: $('#directions-close'),
    swapBtn: $('#swap-btn'),
    routeState: $('#route-state'),
    originInput: $('#origin-input'),
    originResults: $('#origin-results'),
    destinationInput: $('#destination-input'),
    destinationResults: $('#destination-results'),
    compassBtn: $('#compass-btn'),
    tiltBtn: $('#tilt-btn'),
    compassNeedle: $('#compass-needle')
  };

  if (!window.L) {
    els.mapLoading.textContent = 'The map library could not be loaded.';
    return;
  }

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ZOOM_DISTANCE_WIDTH = 110; // px span used to measure the current ground distance
  const viewState = {
    initialOverview: true, // keep the guest backdrop / refit the Philippines on role/layout changes until the user moves the map
    applyingInitial: false,
    resizeRaf: 0
  };

  /* ------------------------------------------------------------------------
     Map + basemap layers
     ------------------------------------------------------------------------ */

  const map = L.map(els.map, {
    center: CONFIG.defaultCenter,
    zoom: CONFIG.defaultZoom,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
    minZoom: 3,
    maxZoom: 19,
    zoomControl: false,
    attributionControl: false,
    // Kept so Leaflet's keyboard/inertia paths still run through our
    // Philippines clamp; _limitCenter/_limitOffset below replace its default
    // world-bounds behaviour.
    maxBounds: [
      [PH_VIEW.pan.south, PH_VIEW.pan.west],
      [PH_VIEW.pan.north, PH_VIEW.pan.east]
    ],
    maxBoundsViscosity: 0.9,
    zoomAnimation: !prefersReducedMotion,
    fadeAnimation: !prefersReducedMotion,
    markerZoomAnimation: !prefersReducedMotion
  });

  // Geo helpers -----------------------------------------------------------

  // Allowed map-center interval (world pixels at the given zoom) for one
  // axis. When the viewport fits inside the pan box this is the strict
  // "viewport stays inside the pan box" interval. Near and below the zoom
  // where the viewport becomes larger than the pan box, the interval relaxes
  // smoothly into a small fixed slack around the archipelago, so the country
  // stays in view without snapping the camera while zooming.
  function phAxisCenterRange(minPx, maxPx, halfViewportPx, slackPx, bandPx) {
    const halfPan = Math.max(0, (maxPx - minPx) / 2);
    const band = Math.max(1, bandPx);
    let extra;
    if (halfViewportPx >= halfPan) {
      extra = halfViewportPx - halfPan + slackPx;
    } else {
      const t = Math.max(0, Math.min(1, (halfViewportPx - (halfPan - band)) / band));
      const eased = t * t * (3 - 2 * t);
      extra = slackPx * eased;
    }
    return [minPx + halfViewportPx - extra, maxPx - halfViewportPx + extra];
  }

  function clampCenterToPhilippines(center, zoom, size) {
    const ll = L.latLng(center);
    const z = clampZoom(Number.isFinite(Number(zoom)) ? Number(zoom) : map.getZoom());
    const viewSize = size || map.getSize();
    if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lng)) return ll;
    if (!viewSize || !(viewSize.x > 0) || !(viewSize.y > 0)) return ll;

    const centerPx = map.project(ll, z);
    const panNW = map.project(L.latLng(PH_VIEW.pan.north, PH_VIEW.pan.west), z);
    const panSE = map.project(L.latLng(PH_VIEW.pan.south, PH_VIEW.pan.east), z);

    const panMidY = (panNW.y + panSE.y) / 2;
    const panMidLat = map.unproject(L.point(0, panMidY), z).lat;
    const latPxFor = (degrees) =>
      Math.abs(
        map.project(L.latLng(panMidLat - degrees / 2, 0), z).y -
        map.project(L.latLng(panMidLat + degrees / 2, 0), z).y
      );
    const lngPxPerDegree =
      map.project(L.latLng(0, 1), z).x - map.project(L.latLng(0, 0), z).x;

    const xRange = phAxisCenterRange(
      panNW.x,
      panSE.x,
      viewSize.x / 2,
      PH_VIEW.slackLng * lngPxPerDegree,
      PH_VIEW.softBandLng * lngPxPerDegree
    );
    const yRange = phAxisCenterRange(
      panNW.y,
      panSE.y,
      viewSize.y / 2,
      latPxFor(PH_VIEW.slackLat),
      latPxFor(PH_VIEW.softBandLat)
    );

    const x = Math.max(xRange[0], Math.min(xRange[1], centerPx.x));
    const y = Math.max(yRange[0], Math.min(yRange[1], centerPx.y));
    if (Math.abs(x - centerPx.x) < 0.01 && Math.abs(y - centerPx.y) < 0.01) return ll;
    const clamped = map.unproject(L.point(x, y), z);
    return L.latLng(clamped.lat, clamped.lng);
  }

  function leaveInitialOverview() {
    viewState.initialOverview = false;
  }

  function mapTopDockBottom() {
    const dock = document.querySelector('.top-dock');
    if (!dock) return 0;
    const style = window.getComputedStyle(dock);
    if (style.display === 'none' || style.visibility === 'hidden') return 0;
    const rect = dock.getBoundingClientRect();
    return rect.height > 0 ? rect.bottom : 0;
  }

  function mapRightControlsInset() {
    const actions = document.querySelector('.map-actions');
    if (!actions) return 0;
    const style = window.getComputedStyle(actions);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return 0;
    const rect = actions.getBoundingClientRect();
    const viewportWidth = map.getSize().x;
    if (!(rect.width > 0) || !(rect.height > 0) || rect.left <= 0 || rect.left >= viewportWidth) return 0;
    const inset = viewportWidth - rect.left;
    // Only reserve a side rail, never a panel that covers most of the map.
    return inset < viewportWidth * 0.4 ? inset : 0;
  }

  function computePhilippinesInitialView() {
    const size = map.getSize();
    const mobile = window.matchMedia('(max-width: 760px)').matches;
    const gap = PH_VIEW.initialGap;
    // The map fills the app shell (viewport). Do not use getBoundingClientRect
    // on the map here: the guest landing scales the map with a CSS transform.
    const dockBottom = mapTopDockBottom();
    const topPad = dockBottom > 0 ? dockBottom + gap.top : gap.top;
    const bottomPad = mobile ? gap.mobileBottom : gap.bottom;
    const sidePad = mobile ? gap.mobileSide : gap.side;
    const availH = Math.max(40, size.y - topPad - bottomPad);

    const nw0 = map.project(L.latLng(PH_VIEW.land.north, PH_VIEW.land.west), 0);
    const se0 = map.project(L.latLng(PH_VIEW.land.south, PH_VIEW.land.east), 0);
    const boundsW = se0.x - nw0.x;
    const boundsH = se0.y - nw0.y;
    const snap = map.options.zoomSnap || 0.25;
    const fittedZoom = (availW) => {
      const exactZoom = Math.min(Math.log2(availW / boundsW), Math.log2(availH / boundsH));
      return clampZoom(Math.floor((exactZoom + 1e-6) / snap) * snap);
    };

    // Normally the land box is centred in the viewport. Only when the floating
    // control rail would cover the archipelago's eastern edge (narrow phones)
    // do we treat the rail as reserved space and shrink/shift the fit.
    const fullAvailW = Math.max(40, size.x - sidePad * 2);
    let availW = fullAvailW;
    let zoom = fittedZoom(availW);
    let desiredX = size.x / 2;
    const controlsInset = mapRightControlsInset();
    const landWidth = boundsW * Math.pow(2, zoom);
    const overlapsRail =
      controlsInset > 0 &&
      size.x / 2 + landWidth / 2 > size.x - controlsInset - 6;
    if (overlapsRail) {
      const rightPad = controlsInset + sidePad;
      availW = Math.max(40, size.x - sidePad - rightPad);
      zoom = fittedZoom(availW);
      desiredX = sidePad + availW / 2;
    }
    const desiredY = topPad + availH / 2;

    const nw = map.project(L.latLng(PH_VIEW.land.north, PH_VIEW.land.west), zoom);
    const se = map.project(L.latLng(PH_VIEW.land.south, PH_VIEW.land.east), zoom);
    const centerPx = L.point(
      (nw.x + se.x) / 2 + (size.x / 2 - desiredX),
      (nw.y + se.y) / 2 + (size.y / 2 - desiredY)
    );
    const rawCenter = map.unproject(centerPx, zoom);
    const center = clampCenterToPhilippines(rawCenter, zoom, size);
    return { center, zoom };
  }

  function landingBackdropZoom() {
    return window.innerWidth < 1000
      ? Math.max(13, CONFIG.landingZoom - 0.5)
      : CONFIG.landingZoom;
  }

  // The guest landing keeps the original blurred city-scale map backdrop
  // (Tangub City, Misamis Occidental) behind its card. It is still inside the
  // Philippine pan limits, so the same camera clamp applies.
  function computeLandingBackdropView() {
    const zoom = clampZoom(landingBackdropZoom());
    const center = clampCenterToPhilippines(L.latLng(CONFIG.landingCenter), zoom, map.getSize());
    return { center, zoom };
  }

  function applyCameraView(view) {
    viewState.applyingInitial = true;
    try {
      setLeafletView(view.center, view.zoom);
      if (cameraAvailable() && maplibreMap && camera.active) {
        const bearing = normalizeBearing(maplibreMap.getBearing());
        const pitch = clampPitch(maplibreMap.getPitch());
        maplibreMap.jumpTo({
          center: [view.center.lng, view.center.lat],
          zoom: view.zoom - 1,
          bearing,
          pitch
        });
      }
    } finally {
      viewState.applyingInitial = false;
    }
  }

  function applyLandingBackdropView() {
    applyCameraView(computeLandingBackdropView());
  }

  // Keeps the landing backdrop in place until sign-in; once the role is
  // passenger/driver the initial camera is the fitted Philippines overview.
  function applyInitialView() {
    if (!viewState.initialOverview) return;
    if (document.body.dataset.role === 'guest') {
      applyLandingBackdropView();
      return;
    }
    applyCameraView(computePhilippinesInitialView());
  }

  // Leaflet's stock bounds code only understands a single box and centres the
  // viewport when the viewport is bigger than that box. Replace its clamping
  // hooks on this map instance with the Philippines-aware versions, and make
  // native drag / panBy / flyTo targets pass through the same clamp.
  function setupPhilippinesPanLimits() {
    map._limitCenter = function (center, zoom) {
      const z = Number.isFinite(Number(zoom)) ? Number(zoom) : this.getZoom();
      return clampCenterToPhilippines(center, z, this.getSize());
    };

    map._limitOffset = function (offset, maxBounds) {
      const off = L.point(offset);
      if (!off.x && !off.y) return off;
      const z = this.getZoom();
      const current = this.getCenter();
      const candidatePx = this.project(current, z).add(off);
      const candidate = this.unproject(candidatePx, z);
      const clamped = clampCenterToPhilippines(candidate, z, this.getSize());
      const correction = this.project(clamped, z).subtract(candidatePx);
      return off.add(correction);
    };

    const dragging = map.dragging;
    if (dragging && dragging._draggable) {
      const draggable = dragging._draggable;
      if (dragging._onPreDragLimit) {
        draggable.off('predrag', dragging._onPreDragLimit, dragging);
      }
      // Leaflet's dragging handler re-binds `_onPreDragLimit` every time the
      // handler is re-enabled (for example after leaving the rotated camera),
      // so neutralise the method as well as removing the current listener.
      dragging._onPreDragLimit = function () {};
      draggable.on('dragstart', () => {
        dragging._wmStartCenter = map.getCenter();
        dragging._wmStartZoom = map.getZoom();
      }, dragging);
      draggable.on('predrag', () => {
        const startPos = draggable._startPos;
        const nextPos = draggable._newPos;
        if (!startPos || !nextPos || !dragging._wmStartCenter) return;
        const dx = nextPos.x - startPos.x;
        const dy = nextPos.y - startPos.y;
        if (!dx && !dy) return;
        const z = dragging._wmStartZoom;
        const startPx = map.project(dragging._wmStartCenter, z);
        const candidate = map.unproject(startPx.subtract(L.point(dx, dy)), z);
        const clamped = clampCenterToPhilippines(candidate, z, map.getSize());
        const allowedDelta = startPx.subtract(map.project(clamped, z));
        draggable._newPos = startPos.add(allowedDelta);
      }, dragging);
    }

    const nativePanBy = map.panBy.bind(map);
    map.panBy = function (offset, options) {
      if (!viewState.applyingInitial) leaveInitialOverview();
      const pt = L.point(offset).round();
      if (!pt.x && !pt.y) return nativePanBy(pt, options);
      return nativePanBy(this._limitOffset(pt, this.options.maxBounds), options);
    };

    const nativeFlyTo = map.flyTo.bind(map);
    map.flyTo = function (center, zoom, options) {
      const targetZoom = clampZoom(zoom == null ? this.getZoom() : Number(zoom));
      const clamped = clampCenterToPhilippines(L.latLng(center), targetZoom, this.getSize());
      return nativeFlyTo(clamped, targetZoom, options);
    };

    ['fitBounds', 'flyToBounds'].forEach((name) => {
      const native = map[name].bind(map);
      map[name] = function (bounds, options) {
        leaveInitialOverview();
        return native(bounds, options);
      };
    });
  }

  function enforcePhilippinesViewport() {
    const z = map.getZoom();
    const current = map.getCenter();
    const clamped = clampCenterToPhilippines(current, z, map.getSize());
    if (clamped.distanceTo(current) < 0.05) return;
    if (cameraAvailable() && camera.active) {
      cameraAnimateTo(clamped, z, { animate: false });
    } else {
      setLeafletView(clamped, z);
    }
  }

  function schedulePhilippinesResize() {
    if (viewState.resizeRaf) cancelAnimationFrame(viewState.resizeRaf);
    viewState.resizeRaf = requestAnimationFrame(() => {
      viewState.resizeRaf = 0;
      map.invalidateSize({ pan: false });
      if (viewState.initialOverview) applyInitialView();
      else enforcePhilippinesViewport();
    });
  }

  function createOsmTileLayer() {
    const layer = L.tileLayer(CONFIG.tileUrl, {
      maxZoom: 19,
      attribution: CONFIG.tileAttribution,
      referrerPolicy: 'strict-origin-when-cross-origin'
    });

    // Served pages use normal <img> tile requests, which include the required
    // HTTP Referer. Pages opened from file:// (or a non-HTTP preview) cannot
    // send Referer, so identify this app with X-Requested-With as allowed by
    // the OpenStreetMap tile usage policy.
    const isWebPage = window.location.protocol === 'http:' || window.location.protocol === 'https:';
    if (isWebPage) return layer;

    layer.createTile = function createIdentifiedTile(coords, done) {
      const tile = document.createElement('img');
      tile.alt = '';
      tile.setAttribute('role', 'presentation');

      const controller = new AbortController();
      let objectUrl = null;
      tile._osmTileRequest = controller;

      const finish = (error) => {
        if (controller.signal.aborted) return;
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
        }
        done(error || null, tile);
      };

      fetch(this.getTileUrl(coords), {
        headers: { 'X-Requested-With': CONFIG.tileAppId },
        referrerPolicy: 'strict-origin-when-cross-origin',
        signal: controller.signal
      })
        .then((response) => {
          if (!response.ok) throw new Error(`Tile request failed (${response.status})`);
          return response.blob();
        })
        .then((blob) => {
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          tile.src = objectUrl;
        })
        .catch((error) => {
          if (error && error.name === 'AbortError') return;
          finish(error instanceof Error ? error : new Error('Tile request failed'));
        });

      tile.addEventListener('load', () => finish());
      tile.addEventListener('error', () => finish(new Error('Tile image failed to load')));

      return tile;
    };

    layer.on('tileunload', (event) => {
      const tile = event.tile;
      if (tile && tile._osmTileRequest) {
        tile._osmTileRequest.abort();
        tile._osmTileRequest = null;
      }
    });

    return layer;
  }

  const layers = {
    accuracy: L.layerGroup().addTo(map),
    routeLine: L.layerGroup().addTo(map),
    search: L.layerGroup().addTo(map),
    pins: L.layerGroup().addTo(map),
    endpoints: L.layerGroup().addTo(map),
    buses: L.layerGroup().addTo(map),
    driver: L.layerGroup().addTo(map)
  };

  /* ------------------------------------------------------------------------
     Map camera — free 360° rotation (bearing), 3D tilt (pitch) and smooth
     camera-driven zoom. The MapLibre GL camera renders the rotated/tilted
     basemap edge-to-edge, and Leaflet overlays (markers, popups, tooltips,
     routes, circles) are re-aligned to the GL projection on every frame while
     the camera is off north-up. At bearing 0 / pitch 0 the stock Leaflet code
     path runs untouched.

     Gestures
       Desktop : left-drag pans; right-drag or Ctrl/⌘-drag rotates + tilts
                 (hold Shift to rotate without tilting); wheel / trackpad
                 pinch zooms around the pointer; double-click zooms.
       Touch   : one finger pans; two fingers pinch-zoom, twist to rotate
                 360° and drag up/down to tilt.
       Buttons : compass resets to north-up & flat; tilt toggles the 3D view.

     Rotated / tilted basemap — markers, pins, popups and tooltips do NOT spin
     with the map: they stay upright on screen and only their anchor points
     track the map's projected locations. Routes, circles and polygons are
     redrawn in map space (shadow pane) so they follow the rotated basemap.

     Rotation convention (verified against MapLibre's projection): a positive
     bearing rotates the basemap content counter-clockwise, twisting clockwise
     lowers the bearing, and dragging right also lowers the bearing.
     ------------------------------------------------------------------------ */

  const CAMERA_TUNING = Object.freeze({
    maxPitch: 60,             // deg — tilt limit (MapLibre 3D view)
    minPitch: 0,              // deg — flat map
    rotatePerPx: 0.28,        // deg of bearing per px of horizontal drag
    tiltPerPx: 0.24,          // deg of pitch per px of vertical drag
    touchTiltPerPx: 0.3,      // deg of pitch per px of two-finger vertical drag
    wheelZoomStep: 0.5,       // zoom levels per standard 100px wheel notch
    wheelSmoothingMs: 85,     // time constant of the wheel zoom ease
    wheelIdleMs: 130,         // quiet time before a wheel zoom snaps to the grid
    zoomAnimMs: 220,          // GL zoom ease duration
    flyMs: 650,               // GL fly duration (flyTo / flyToBounds / setView)
    inertiaDecay: 0.93,       // per-16.7ms velocity retention after pan release
    inertiaMin: 0.02,         // px/ms — pan inertia stops below this
    rotateInertiaDecay: 0.92, // per-16.7ms retention after rotate/tilt release
    rotateInertiaMin: 0.004,  // deg/ms — rotate inertia stops below this
    maxPanVelocity: 2.6,      // px/ms
    maxRotateVelocity: 1.1,   // deg/ms
    dragClickTolerance: 6,    // px — movement that turns a press into a drag
    bearingEpsilon: 0.05,     // deg — values this close to 0 are north-up
    pitchEpsilon: 0.08        // deg — pitch values this close to 0 are flat
  });

  const camera = {
    bearing: 0,
    pitch: 0,
    active: false,            // true while off north-up (overlay sync running)
    rafId: 0,
    dirty: false,             // overlay state changed outside a GL render
    watchdog: 0,              // idle frames since the last sync
    syncing: false,           // reentrancy guard for syncOverlays
    animToken: 0,             // invalidates older GL animation callbacks
    animZoom: false,
    suppressSync: false,      // GL plugin must not snap GL during GL animations
    savedZoomSnap: null,      // zoomSnap parked at 0 during continuous pinch/wheel
    pan: null,                // active pan gesture (mouse drag / one finger)
    pinch: null,              // active two-finger gesture
    rotate: null,             // active rotate/tilt gesture (mouse)
    gesture: null,            // active Safari trackpad gesture
    inertia: 0,               // pan inertia rAF id
    rotateInertia: 0,         // rotate/tilt inertia rAF id
    wheel: null,              // active smooth wheel zoom animation
    dragMoved: false,         // a camera drag happened — suppress the next click
    dragMovedTimer: 0,
    holdUntil: 0,             // keep sync alive through programmatic eases
    pendingAutoPan: false,    // popup opened — adjust pan after next overlay sync
    shadowPane: null,
    shadowSvg: null,
    shadowSize: null,
    touchedOverlays: new Set(), // overlay elements given camera transforms
    lastNeedle: null,
    lastTiltOn: null
  };

  // Original Leaflet view methods, captured before the camera patches them.
  const leafletOriginals = { setView: null, setZoom: null, flyTo: null, panBy: null };

  function cameraAvailable() {
    return !baseMapFallback && Boolean(maplibreMap);
  }

  function normalizeBearing(value) {
    let b = ((Number(value) || 0) % 360 + 360) % 360;
    if (b > 180) b -= 360;
    return Math.abs(b) < CAMERA_TUNING.bearingEpsilon ? 0 : b;
  }

  function cameraMaxPitch() {
    let max = CAMERA_TUNING.maxPitch;
    if (maplibreMap && typeof maplibreMap.getMaxPitch === 'function') {
      const glMax = Number(maplibreMap.getMaxPitch());
      if (Number.isFinite(glMax)) max = Math.min(max, glMax);
    }
    return max;
  }

  function clampPitch(value) {
    const p = Number(value);
    if (!Number.isFinite(p)) return CAMERA_TUNING.minPitch;
    return Math.max(CAMERA_TUNING.minPitch, Math.min(cameraMaxPitch(), p));
  }

  // Clamp + flatten tiny residuals so the map can return to a clean flat
  // state after gestures (lets the sync loop exit at exactly 0/0).
  function normalizePitch(value) {
    const p = clampPitch(value);
    return p < CAMERA_TUNING.pitchEpsilon ? CAMERA_TUNING.minPitch : p;
  }

  function clampZoom(z) {
    return Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z));
  }

  // Current zoom-distance readout shown beside the + / − zoom buttons. It
  // replaces the separate Leaflet scale control and follows the live zoom from
  // Leaflet (north-up) or the GL camera (rotated/tilted, animated zoom).
  function displayZoomLevel() {
    if (cameraAvailable() && camera.active) {
      try {
        const glZoom = Number(maplibreMap.getZoom()) + 1;
        if (Number.isFinite(glZoom)) return glZoom;
      } catch (error) {
        // Fall through to Leaflet's zoom if the GL camera is unavailable.
      }
    }
    return map.getZoom();
  }

  function zoomDistanceMeters(zoom) {
    const z = Number(zoom);
    if (!Number.isFinite(z)) return 0;
    let center = map.getCenter();
    if (cameraAvailable() && camera.active) {
      try {
        const glCenter = maplibreMap.getCenter();
        if (glCenter && Number.isFinite(glCenter.lat) && Number.isFinite(glCenter.lng)) {
          center = L.latLng(glCenter.lat, glCenter.lng);
        }
      } catch (error) {
        // Keep Leaflet's center if the GL camera cannot be read.
      }
    }
    const projected = map.project(center, z);
    const halfSpan = ZOOM_DISTANCE_WIDTH / 2;
    const left = map.unproject(projected.subtract([halfSpan, 0]), z);
    const right = map.unproject(projected.add([halfSpan, 0]), z);
    const meters = map.distance(left, right);
    return Number.isFinite(meters) && meters > 0 ? meters : 0;
  }

  function roundZoomDistance(meters) {
    if (!Number.isFinite(meters) || meters <= 0) return 0;
    const exponent = Math.floor(Math.log10(meters));
    const magnitude = Math.pow(10, exponent);
    const normalized = meters / magnitude; // 1 <= normalized < 10
    const steps = [1, 2, 3, 5, 10];
    let best = steps[0];
    let bestDiff = Infinity;
    steps.forEach((step) => {
      const diff = Math.abs(normalized - step);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = step;
      }
    });
    return Math.round(best * magnitude * 1000) / 1000;
  }

  function formatZoomDistance(meters) {
    const rounded = roundZoomDistance(meters);
    if (!rounded) return '—';
    if (rounded >= 1000) return `${rounded / 1000} km`;
    return `${rounded} m`;
  }

  function updateZoomDistanceLabel() {
    if (!els.zoomDistance) return;
    const meters = zoomDistanceMeters(displayZoomLevel());
    const rounded = roundZoomDistance(meters);
    const text = formatZoomDistance(meters);
    if (state.zoomDistanceText === text && state.zoomDistanceMeters === rounded) return;
    state.zoomDistanceText = text;
    state.zoomDistanceMeters = rounded;
    els.zoomDistance.textContent = text;
    els.zoomDistance.dataset.meters = String(rounded);
    els.zoomDistance.setAttribute('aria-label', `Current map scale: ${text}`);
    els.zoomDistance.title = `Current map scale: ${text}`;
  }

  function snapToStep(z, step) {
    return step ? Math.round(z / step) * step : z;
  }

  function snapZoom(z) {
    return snapToStep(z, map.options.zoomSnap || 0);
  }

  function disableMapZoomSnap() {
    if (camera.savedZoomSnap == null) camera.savedZoomSnap = map.options.zoomSnap || 0;
    map.options.zoomSnap = 0;
  }

  function restoreMapZoomSnap() {
    if (camera.savedZoomSnap == null) return;
    map.options.zoomSnap = camera.savedZoomSnap;
    camera.savedZoomSnap = null;
  }

  function cameraGesturesBusy() {
    return Boolean(
      camera.pan || camera.pinch || camera.rotate || camera.gesture ||
      camera.inertia || camera.rotateInertia || camera.wheel
    );
  }

  // Geo helpers -----------------------------------------------------------

  function lngPerPx(zoomGL) {
    return 360 / (512 * Math.pow(2, zoomGL));
  }

  // Shift a LngLat by screen pixels at the given GL zoom (small distances).
  function lngLatShiftPx(ll, dx, dy, zoomGL) {
    const k = lngPerPx(zoomGL);
    const lat = ll.lat - dy * k * Math.cos((ll.lat * Math.PI) / 180);
    const lng = ll.lng + dx * k;
    return { lat: Math.max(-85, Math.min(85, lat)), lng };
  }

  function lngLatOf(value) {
    const ll = L.latLng(value);
    return { lat: ll.lat, lng: ll.lng };
  }

  // GL canvas offset ------------------------------------------------------
  // The GL canvas is oversized (padding) and offset inside the tile pane, so
  // GL pixel coordinates and container pixel coordinates differ by glOff:
  //   containerPoint = glProject(latlng) + glOff
  //   glUnproject needs (containerPoint - glOff)
  function glContainerOffset() {
    // The plugin stores the container position as a plain {x,y} object (not a
    // L.Point), so both sides are normalized before the add.
    return L.point(L.DomUtil.getPosition(glLayer.getContainer()) || { x: 0, y: 0 })
      .add(L.point(map._getMapPanePos() || { x: 0, y: 0 }));
  }

  function screenToLngLat(clientX, clientY) {
    const rect = els.map.getBoundingClientRect();
    const off = glContainerOffset();
    const x = clientX - rect.left - off.x;
    const y = clientY - rect.top - off.y;
    const ll = maplibreMap.unproject([x, y]);
    return { lat: ll.lat, lng: ll.lng };
  }

  // Update Leaflet's logical view without animations or recursive camera
  // hooks. zoomSnap is bypassed so continuous (mid-gesture) zooms are stored
  // exactly; grid snapping happens when gestures/commands settle.
  function setLeafletView(center, zoom) {
    const z = Number.isFinite(Number(zoom)) ? Number(zoom) : map.getZoom();
    const ll = clampCenterToPhilippines(L.latLng(center), z, map.getSize());
    const savedSnap = map.options.zoomSnap;
    if (savedSnap) map.options.zoomSnap = 0;
    try {
      // `reset` skips Leaflet's animated zoom/pan attempts; without it the
      // native setView would call `this.panBy` for same-zoom moves, which is
      // our camera override while rotated — recursing back into setView.
      if (leafletOriginals.setView) leafletOriginals.setView(ll, z, { animate: false, reset: true });
      else map.setView(ll, z, { animate: false, reset: true });
    } finally {
      map.options.zoomSnap = savedSnap;
    }
  }

  // Abort any in-flight Leaflet animation (native zoom/pan) and clear the
  // leftover zoom-anim state that would otherwise keep CSS-transforming the
  // GL canvas and panes while the camera owns the view.
  function stopLeafletAnimations() {
    try { if (typeof map._stop === 'function') map._stop(); } catch (error) { /* nothing running */ }
    if (map._animatingZoom) {
      map._animatingZoom = false;
      map._tempFireZoomEvent = false;
      if (map._mapPane && map._mapPane.classList) map._mapPane.classList.remove('leaflet-zoom-anim');
    }
    if (map._panAnim && map._panAnim._inProgress) {
      try { map._panAnim.stop(); } catch (error) { /* nothing running */ }
    }
    if (glLayer) {
      glLayer._zooming = false;
      const canvas = maplibreMap && maplibreMap._actualCanvas;
      if (canvas) {
        try { L.DomUtil.setTransform(canvas, L.point(0, 0), 1); } catch (error) { /* ignore */ }
      }
    }
  }

  // Move the GL camera so that `anchorLL` sits at client point `screenPt`
  // under the requested zoom/bearing/pitch. Perspective projection is
  // nonlinear and rotated, so solve with Newton iterations on a numerically
  // measured Jacobian (how the projected anchor moves when the centre is
  // nudged east/south). This is independent of rotation-sign conventions and
  // converges to sub-pixel accuracy in a few rounds.
  function jumpToAnchor(anchorLL, screenPt, zoomLeaflet, bearing, pitch) {
    const zoomGL = zoomLeaflet - 1;
    const rect = els.map.getBoundingClientRect();
    const off = glContainerOffset();
    const targetX = screenPt.x - rect.left - off.x;
    const targetY = screenPt.y - rect.top - off.y;
    const b = normalizeBearing(bearing);
    const p = clampPitch(pitch);
    let center = maplibreMap.getCenter();
    const projectWith = (c) => {
      maplibreMap.jumpTo({ center: [c.lng, c.lat], zoom: zoomGL, bearing: b, pitch: p });
      return maplibreMap.project([anchorLL.lng, anchorLL.lat]);
    };
    for (let i = 0; i < 8; i++) {
      const shown = projectWith(center);
      const errX = targetX - shown.x;
      const errY = targetY - shown.y;
      if (Math.abs(errX) < 0.2 && Math.abs(errY) < 0.2) break;
      const d = 2; // map pixels
      const pe = projectWith(lngLatShiftPx(center, d, 0, zoomGL));
      const ps = projectWith(lngLatShiftPx(center, 0, d, zoomGL));
      const j00 = (pe.x - shown.x) / d, j01 = (ps.x - shown.x) / d;
      const j10 = (pe.y - shown.y) / d, j11 = (ps.y - shown.y) / d;
      const det = j00 * j11 - j01 * j10;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-9) break;
      let sx = (errX * j11 - j01 * errY) / det;
      let sy = (j00 * errY - errX * j10) / det;
      const step = Math.hypot(sx, sy);
      if (step > 1500) { sx *= 1500 / step; sy *= 1500 / step; }
      center = lngLatShiftPx(center, sx, sy, zoomGL);
    }
    // Keep every solved camera position inside the Philippines viewport; when
    // the pointer pushes past an edge the map stops there (the grabbed anchor
    // naturally slides instead of dragging the camera out of the country).
    const clamped = clampCenterToPhilippines(L.latLng(center.lat, center.lng), zoomLeaflet, map.getSize());
    const result = { lat: clamped.lat, lng: clamped.lng };
    projectWith(result);
    return result;
  }

  // Shadow vector pane ----------------------------------------------------

  function ensureCameraDom() {
    if (camera.shadowPane) return;
    const pane = map.createPane('wmShadowPane');
    pane.style.zIndex = '450'; // above vector overlays (400), below markers (600)
    pane.style.pointerEvents = 'none';
    pane.style.visibility = 'hidden';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'map-vector-shadow');
    pane.appendChild(svg);
    camera.shadowPane = pane;
    camera.shadowSvg = svg;
  }

  function circleRingPoints(center, radiusMeters, steps) {
    const ring = [];
    const lat1 = (center.lat * Math.PI) / 180;
    const lng1 = (center.lng * Math.PI) / 180;
    const angular = radiusMeters / 6378137;
    for (let i = 0; i <= steps; i++) {
      const brg = (i / steps) * Math.PI * 2;
      const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(brg));
      const lng2 = lng1 + Math.atan2(Math.sin(brg) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2));
      ring.push(L.latLng((lat2 * 180) / Math.PI, (lng2 * 180) / Math.PI));
    }
    return ring;
  }

  function shadowPathFromLatLngs(latlngs, close, gl, off, panePos, layer) {
    let d = '';
    for (let i = 0; i < latlngs.length; i++) {
      const p = gl.project([latlngs[i].lng, latlngs[i].lat]);
      d += (i ? 'L' : 'M') + (p.x + off.x - panePos.x).toFixed(1) + ' ' + (p.y + off.y - panePos.y).toFixed(1);
    }
    if (close) d += 'Z';
    const o = layer.options || {};
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', close ? (o.fillColor || o.color || '#3388ff') : 'none');
    path.setAttribute('fill-opacity', close ? (o.fillOpacity != null ? o.fillOpacity : 0.2) : 0);
    path.setAttribute('stroke', o.stroke === false ? 'none' : (o.color || '#3388ff'));
    path.setAttribute('stroke-opacity', o.opacity != null ? o.opacity : 1);
    path.setAttribute('stroke-width', o.weight || 3);
    if (o.dashArray) path.setAttribute('stroke-dasharray', o.dashArray);
    path.setAttribute('stroke-linecap', o.lineCap || 'round');
    path.setAttribute('stroke-linejoin', o.lineJoin || 'round');
    return path;
  }

  // Flatten nested LatLng lists (Polygon rings, Multi* geometries) one level
  // at a time until every entry is a LatLng.
  function flattenLatLngs(list) {
    const parts = Array.isArray(list) ? list : [list];
    if (parts.length && parts[0] instanceof L.LatLng) return [parts];
    const out = [];
    parts.forEach((part) => {
      if (!part || !part.length) return;
      if (part[0] instanceof L.LatLng) out.push(part);
      else flattenLatLngs(part).forEach((p) => out.push(p));
    });
    return out;
  }

  // Re-draw routes / circles in the shadow pane while the camera is rotated,
  // matching the GL projection (Leaflet's own SVG would stay unrotated).
  function drawShadowVectors(panePos) {
    const svg = camera.shadowSvg;
    if (!svg) return;
    const size = map.getSize();
    if (!camera.shadowSize || camera.shadowSize.x !== size.x || camera.shadowSize.y !== size.y) {
      svg.setAttribute('width', size.x);
      svg.setAttribute('height', size.y);
      camera.shadowSize = size;
    }
    const gl = maplibreMap;
    const off = glContainerOffset();
    svg.replaceChildren();
    map.eachLayer((layer) => {
      if (layer instanceof L.Polyline) {
        const close = layer instanceof L.Polygon || Boolean(layer.options && layer.options.fill);
        flattenLatLngs(layer.getLatLngs()).forEach((part) => {
          if (part.length >= (close ? 3 : 2)) svg.appendChild(shadowPathFromLatLngs(part, close, gl, off, panePos, layer));
        });
      } else if (layer instanceof L.Circle) {
        const ring = circleRingPoints(layer.getLatLng(), layer.getRadius(), 48);
        svg.appendChild(shadowPathFromLatLngs(ring, true, gl, off, panePos, layer));
      } else if (layer instanceof L.CircleMarker) {
        const p = gl.project([layer.getLatLng().lng, layer.getLatLng().lat]);
        const r = layer.options.radius || 10;
        const x = p.x + off.x - panePos.x;
        const y = p.y + off.y - panePos.y;
        const o = layer.options || {};
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', `M${x - r} ${y}A${r} ${r} 0 1 1 ${x + r} ${y}A${r} ${r} 0 1 1 ${x - r} ${y}Z`);
        path.setAttribute('fill', o.fillColor || o.color || '#3388ff');
        path.setAttribute('fill-opacity', o.fillOpacity != null ? o.fillOpacity : 0.2);
        path.setAttribute('stroke', o.stroke === false ? 'none' : (o.color || '#3388ff'));
        path.setAttribute('stroke-opacity', o.opacity != null ? o.opacity : 1);
        path.setAttribute('stroke-width', o.weight || 3);
        svg.appendChild(path);
      }
    });
  }

  // Overlay anchors ---------------------------------------------------------

  function pointValue(value) {
    if (value == null) return [0, 0];
    if (typeof value.x === 'number') return [value.x, value.y];
    if (Array.isArray(value)) return [value[0] || 0, value[1] || 0];
    return [0, 0];
  }

  // The anchor Leaflet measures popup/tooltip placement from (icon-relative
  // for markers, [0,0] otherwise). Sticky tooltips have no source anchor.
  function overlayAnchorOf(overlay) {
    try {
      if (overlay && typeof overlay._getAnchor === 'function') return pointValue(overlay._getAnchor());
    } catch (error) { /* non-marker sources have no anchor */ }
    return [0, 0];
  }

  // Per-frame overlay alignment -------------------------------------------

  // The small direction arrow inside a pin head (passenger / live bus / driver)
  // is the only part of a marker that turns: the icon itself stays a screen-
  // upright billboard, while the arrow rotates to `heading - camera.bearing`
  // (CSS clockwise degrees, matching the compass needle convention) so it keeps
  // pointing along the direction of travel on a rotated/tilted map.
  function applyMarkerHeadingTransform(el, bearing) {
    if (!el) return;
    const dir = el.__wmHeading;
    if (!dir) return;
    let headingEl = el.__wmHeadingEl;
    if (!headingEl) {
      headingEl = el.querySelector ? el.querySelector('.marker-heading') : null;
      el.__wmHeadingEl = headingEl;
    }
    if (!headingEl) return;
    const angle = dir.deg - (Number(bearing) || 0);
    headingEl.style.transform = `rotate(${angle.toFixed(2)}deg)`;
  }

  function setMarkerDirection(marker, heading, moving) {
    const el = marker && marker.getElement ? marker.getElement() : null;
    if (!el) return;
    const deg = Number(heading);
    const hasHeading = heading !== null && heading !== undefined && Number.isFinite(deg);
    if (hasHeading) {
      el.__wmHeading = { deg: ((deg % 360) + 360) % 360 };
    }
    el.classList.toggle('is-moving', moving === true && hasHeading);
    const bearing = camera.active && cameraAvailable() ? normalizeBearing(maplibreMap.getBearing()) : 0;
    applyMarkerHeadingTransform(el, bearing);
  }

  // Place a marker icon as a screen-upright billboard at its GL-projected
  // ground point. Pins never spin with the basemap (the transform is a pure
  // translation — no rotate/skew), so only the anchor tip tracks the map and
  // the pin stays vertical in every bearing/tilt. The direction arrow inside
  // the pin head follows the camera bearing in the same pass.
  function placeMarkerUpright(layer, gl, off, panePos) {
    const el = layer.getElement && layer.getElement();
    if (!el || !layer.getLatLng) return false;
    const ll = layer.getLatLng();
    if (!ll) return false;
    const p = gl.project([ll.lng, ll.lat]);
    const icon = layer.options && layer.options.icon;
    const anchor = pointValue(icon && icon.options && icon.options.iconAnchor);
    camera.touchedOverlays.add(el);
    el.style.transformOrigin = anchor[0] + 'px ' + anchor[1] + 'px';
    el.style.transform =
      `translate3d(${(p.x + off.x - panePos.x).toFixed(2)}px,${(p.y + off.y - panePos.y).toFixed(2)}px,0)`;
    applyMarkerHeadingTransform(el, gl.getBearing());
    return true;
  }

  // Leaflet places popups with bottom/left plus (for zoom-animated maps) a
  // transform of (geoLayerPoint + popupAnchor). The tail tip always lands on
  // geoLayerPoint + anchor, at local border-box point
  //   q = (round(w/2) - offset.x, marginBottom + h - offset.y)
  // so we translate by the GL-vs-Leaflet delta keeping the popup upright
  // (markers never rotate, so their popup anchor stays unrotated too). For
  // non-zoom-animated maps (reduced motion) Leaflet folds geo+anchor+offset
  // into left/bottom instead, so only the delta is applied as a transform.
  function syncPopupOverlay(popup, gl, off) {
    const el = popup._container;
    const ll = popup._latlng;
    if (!el || !ll || !popup._map) return;
    camera.touchedOverlays.add(el);
    const p = gl.project([ll.lng, ll.lat]);
    const native = map.latLngToContainerPoint(ll);
    const dx = p.x + off.x - native.x;
    const dy = p.y + off.y - native.y;
    const anchor = overlayAnchorOf(popup);
    const geoLayer = map.latLngToLayerPoint(ll);
    const offset = pointValue(popup.options.offset != null ? popup.options.offset : [0, 7]);
    const w = el.offsetWidth || 0;
    const h = el.offsetHeight || 0;
    const marginBottom = parseFloat(window.getComputedStyle(el).marginBottom) || 0;
    const qx = Math.round(w / 2) - offset[0];
    const qy = marginBottom + h - offset[1];
    let tx;
    let ty;
    if (popup._zoomAnimated) {
      tx = geoLayer.x + anchor[0] + dx;
      ty = geoLayer.y + anchor[1] + dy;
    } else {
      // Leaflet already baked the anchor into left/bottom.
      tx = dx;
      ty = dy;
    }
    el.style.transformOrigin = qx + 'px ' + qy + 'px';
    el.style.transform = `translate3d(${tx.toFixed(2)}px,${ty.toFixed(2)}px,0)`;
  }

  // Mirror Leaflet's Tooltip._setPosition exactly (direction subtractions,
  // auto side selection, offset and source anchor), then add the GL delta and
  // rotate around the arrow contact point (subX, subY).
  function tooltipLayout(tooltip, geoLayer) {
    const el = tooltip._container;
    const w = el.offsetWidth || 0;
    const h = el.offsetHeight || 0;
    const offset = pointValue(tooltip.options.offset || [0, 0]);
    const anchor = overlayAnchorOf(tooltip);
    let dir = tooltip.options.direction || 'auto';
    let subX;
    let subY;
    if (dir === 'top') { subX = w / 2; subY = h; }
    else if (dir === 'bottom') { subX = w / 2; subY = 0; }
    else if (dir === 'center') { subX = w / 2; subY = h / 2; }
    else if (dir === 'right') { subX = 0; subY = h / 2; }
    else if (dir === 'left') { subX = w; subY = h / 2; }
    else {
      const here = map.layerPointToContainerPoint(geoLayer);
      const mid = map.latLngToContainerPoint(map.getCenter());
      if (here.x < mid.x) { dir = 'right'; subX = 0; subY = h / 2; }
      else { dir = 'left'; subX = w + 2 * (offset[0] + anchor[0]); subY = h / 2; }
    }
    return {
      x: geoLayer.x - subX + offset[0] + anchor[0],
      y: geoLayer.y - subY + offset[1] + anchor[1],
      qx: subX,
      qy: subY,
      dir,
      anchorSum: [offset[0] + anchor[0], offset[1] + anchor[1]]
    };
  }

  const TOOLTIP_DIR_CLASSES = ['leaflet-tooltip-right', 'leaflet-tooltip-left', 'leaflet-tooltip-top', 'leaflet-tooltip-bottom'];

  function syncTooltipOverlay(tooltip, gl, off) {
    const el = tooltip._container;
    const ll = tooltip._latlng;
    if (!el || !ll || !tooltip._map) return;
    camera.touchedOverlays.add(el);
    const p = gl.project([ll.lng, ll.lat]);
    const native = map.latLngToContainerPoint(ll);
    const dx = p.x + off.x - native.x;
    const dy = p.y + off.y - native.y;
    const geoLayer = map.latLngToLayerPoint(ll);
    const layout = tooltipLayout(tooltip, geoLayer);
    if (el.__wmTipDir !== layout.dir) {
      el.__wmTipDir = layout.dir;
      TOOLTIP_DIR_CLASSES.forEach((cls) => el.classList.remove(cls));
      el.classList.add('leaflet-tooltip-' + layout.dir);
    }
    // Markers stay upright, so the tooltip offset/anchor stays unrotated too
    // and the callout remains readable instead of slanting with the basemap.
    el.style.transformOrigin = layout.qx + 'px ' + layout.qy + 'px';
    el.style.transform =
      `translate3d(${(geoLayer.x - layout.qx + layout.anchorSum[0] + dx).toFixed(2)}px,${(geoLayer.y - layout.qy + layout.anchorSum[1] + dy).toFixed(2)}px,0)`;
  }

  function syncOverlays() {
    if (!camera.active || !cameraAvailable() || camera.syncing) return;
    camera.syncing = true;
    try {
      const gl = maplibreMap;
      camera.bearing = normalizeBearing(gl.getBearing());
      camera.pitch = normalizePitch(gl.getPitch());
      const panePos = map._getMapPanePos();
      const off = glContainerOffset();

      map.eachLayer((layer) => {
        if (layer instanceof L.Marker) placeMarkerUpright(layer, gl, off, panePos);
        else if (layer instanceof L.Popup) syncPopupOverlay(layer, gl, off);
        else if (layer instanceof L.Tooltip) syncTooltipOverlay(layer, gl, off);
      });

      drawShadowVectors(panePos);
      updateCameraUI();

      if (camera.pendingAutoPan && !camera.suppressSync) {
        camera.pendingAutoPan = false;
        adjustOpenPopupPan();
      }

      if (
        camera.bearing === 0 &&
        camera.pitch === 0 &&
        !cameraGesturesBusy() &&
        !camera.suppressSync &&
        performance.now() >= (camera.holdUntil || 0)
      ) exitCameraSync();
    } catch (error) {
      // A failed overlay sync must never leave the map half-rotated: drop back
      // to the stock north-up Leaflet camera and native overlays.
      resetMapCameraHard();
    } finally {
      camera.syncing = false;
    }
  }

  function markCameraDirty() {
    if (camera.active) camera.dirty = true;
  }

  // The rAF loop reconciles overlays when GL is not rendering (idle map,
  // popups/tooltips opened or updated programmatically) and runs the
  // pendingAutoPan + exit checks. During GL animations the `render` hook
  // keeps overlays in lockstep with each rendered basemap frame.
  function cameraLoop() {
    camera.rafId = 0;
    if (!camera.active) return;
    camera.rafId = requestAnimationFrame(cameraLoop);
    camera.watchdog += 1;
    if (!camera.dirty && camera.watchdog % 10 !== 0) return;
    camera.dirty = false;
    camera.watchdog = 0;
    syncOverlays();
  }

  function onGlRender() {
    if (!camera.active) return;
    syncOverlays();
    updateZoomDistanceLabel();
  }

  // Leaflet state ---------------------------------------------------------

  // Leaflet's TouchZoom may see a two-finger touchstart just before this
  // module takes over. Clear its in-flight state so it neither fights the
  // gesture nor stays stuck the next time Leaflet's native pinch is enabled.
  function releaseLeafletTouchZoomState() {
    const tz = map.touchZoom;
    if (!tz) return;
    tz._zooming = false;
    tz._moved = false;
    if (tz._animRequest) {
      cancelAnimationFrame(tz._animRequest);
      tz._animRequest = null;
    }
  }

  function disableLeafletHandlers() {
    map.dragging.disable();
    map.touchZoom.disable();
    map.scrollWheelZoom.disable();
    map.boxZoom.disable();
    map.doubleClickZoom.disable();
    map.keyboard.disable();
    releaseLeafletTouchZoomState();
  }

  function enableLeafletHandlers() {
    map.dragging.enable();
    map.touchZoom.enable();
    map.scrollWheelZoom.enable();
    map.boxZoom.enable();
    map.doubleClickZoom.enable();
    map.keyboard.enable();
  }

  function enterCameraSync() {
    if (camera.active || !cameraAvailable()) return;
    stopLeafletAnimations();
    camera.active = true;
    camera.dirty = true;
    camera.watchdog = 0;
    ensureCameraDom();
    if (camera.shadowPane) camera.shadowPane.style.visibility = '';
    els.map.classList.add('map-camera-active');
    // The camera module owns dragging/pinch/zoom while rotated/tilted.
    disableLeafletHandlers();
    camera.rafId = requestAnimationFrame(cameraLoop);
  }

  // Put every overlay back on Leaflet's own native layout (transforms,
  // transform-origin and direction classes reset) before the stock code path
  // takes over again at bearing 0 / pitch 0.
  function restoreNativeOverlays() {
    if (!map || typeof map.eachLayer !== 'function') return;
    map.eachLayer((layer) => {
      try {
        if (layer instanceof L.Marker) {
          const el = layer.getElement && layer.getElement();
          if (el) {
            el.style.transformOrigin = '';
            if (typeof layer._setPos === 'function' && layer._map && layer.getLatLng) {
              layer._setPos(layer._map.latLngToLayerPoint(layer.getLatLng()));
            }
            // Native Leaflet overlays are north-up, so only the heading rotation remains.
            applyMarkerHeadingTransform(el, 0);
          }
        } else if (layer instanceof L.Popup || layer instanceof L.Tooltip) {
          if (layer._container) {
            layer._container.style.transformOrigin = '';
            layer._container.style.transform = '';
            if (layer instanceof L.Tooltip && layer._container.__wmTipDir) {
              delete layer._container.__wmTipDir;
            }
          }
          if (typeof layer._updatePosition === 'function' && layer._map) layer._updatePosition();
        }
      } catch (error) { /* keep restoring the remaining overlays */ }
    });
    // Closed popups/tooltips are detached from the map (so not visited above)
    // but keep their containers for reuse — clear any camera transforms/origins
    // left on them so a later native reopen is stock Leaflet.
    if (camera.touchedOverlays) {
      camera.touchedOverlays.forEach((el) => {
        try {
          if (el && !el.isConnected) {
            el.style.transformOrigin = '';
            el.style.transform = '';
            if (el.__wmTipDir) {
              delete el.__wmTipDir;
              el.classList.remove('leaflet-tooltip-top', 'leaflet-tooltip-bottom', 'leaflet-tooltip-left', 'leaflet-tooltip-right');
            }
          }
        } catch (error) { /* ignore stale elements */ }
      });
      camera.touchedOverlays.clear();
    }
  }

  function exitCameraSync() {
    if (!camera.active) return;
    // Stop every camera motion while the sync loop still owns the view.
    clearCameraMotion();
    camera.pendingAutoPan = false;
    camera.animToken += 1;
    if (cameraAvailable()) {
      try { maplibreMap.stop(); } catch (error) { /* nothing running */ }
    }
    camera.suppressSync = false;
    camera.animZoom = false;
    camera.holdUntil = 0;
    // Settle the zoom back onto Leaflet's grid, then make the GL camera match
    // Leaflet's logical view exactly at north-up/flat so the stock rendering
    // resumes pixel-perfect.
    if (cameraAvailable()) {
      const zNow = map.getZoom();
      const zGrid = clampZoom(snapZoom(zNow));
      const raw = map.getCenter();
      let c = clampCenterToPhilippines(raw, zGrid, map.getSize());
      if (Math.abs(zGrid - zNow) > 0.001 || c.distanceTo(raw) > 0.01) {
        setLeafletView(c, zGrid);
        c = map.getCenter();
      }
      try {
        maplibreMap.jumpTo({
          center: [c.lng, c.lat],
          zoom: zGrid - 1,
          bearing: 0,
          pitch: 0
        });
      } catch (error) { /* GL torn down */ }
    }
    camera.active = false;
    camera.dirty = false;
    if (camera.rafId) cancelAnimationFrame(camera.rafId);
    camera.rafId = 0;
    restoreNativeOverlays();
    if (camera.shadowPane) camera.shadowPane.style.visibility = 'hidden';
    els.map.classList.remove('map-camera-active', 'map-rotating', 'map-panning');
    camera.bearing = 0;
    camera.pitch = 0;
    enableLeafletHandlers();
    updateCameraUI();
  }

  // Camera motion cleanup ------------------------------------------------

  function cancelPanInertia() {
    if (!camera.inertia) return;
    cancelAnimationFrame(camera.inertia);
    camera.inertia = 0;
  }

  function cancelRotateInertia() {
    if (!camera.rotateInertia) return;
    cancelAnimationFrame(camera.rotateInertia);
    camera.rotateInertia = 0;
  }

  function cancelWheelZoom() {
    const w = camera.wheel;
    if (!w) return;
    camera.wheel = null;
    if (w.rafId) cancelAnimationFrame(w.rafId);
    restoreMapZoomSnap();
    if (!cameraAvailable() || !maplibreMap) return;
    // Park the continuous zoom back onto the map's zoom grid.
    const zoom = clampZoom(snapZoom(map.getZoom()));
    const rawCenter = maplibreMap.getCenter();
    const c = clampCenterToPhilippines(L.latLng(rawCenter.lat, rawCenter.lng), zoom, map.getSize());
    const bearing = normalizeBearing(maplibreMap.getBearing());
    const pitch = clampPitch(maplibreMap.getPitch());
    const needsJump =
      Math.abs(zoom - (maplibreMap.getZoom() + 1)) > 0.001 ||
      Math.abs(rawCenter.lat - c.lat) > 1e-6 ||
      Math.abs(rawCenter.lng - c.lng) > 1e-6;
    if (needsJump) {
      maplibreMap.jumpTo({ center: [c.lng, c.lat], zoom: zoom - 1, bearing, pitch });
      camera.bearing = bearing;
      camera.pitch = pitch;
      setLeafletView([c.lat, c.lng], zoom);
    }
  }

  function clearCameraMotion() {
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    restoreMapZoomSnap();
    camera.pan = null;
    camera.pinch = null;
    camera.rotate = null;
    camera.gesture = null;
    camera.pendingAutoPan = false;
    els.map.classList.remove('map-rotating', 'map-panning');
  }

  // Stop any in-flight GL animation (ease/fly) and invalidate its callbacks.
  function stopCameraAnimations() {
    camera.animToken += 1;
    if (cameraAvailable()) {
      try { maplibreMap.stop(); } catch (error) { /* no animation running */ }
    }
    camera.suppressSync = false;
    camera.animZoom = false;
    camera.holdUntil = 0;
  }

  // Stop running animations and adopt the exact GL frame as the logical
  // Leaflet view, so an interrupting gesture starts without a jump.
  function adoptGlCamera() {
    if (!cameraAvailable()) return;
    cancelWheelZoom();
    stopLeafletAnimations();
    camera.animToken += 1;
    try { maplibreMap.stop(); } catch (error) { /* no animation running */ }
    camera.suppressSync = false;
    camera.animZoom = false;
    camera.holdUntil = 0;
    const glCenter = maplibreMap.getCenter();
    const glZoom = clampZoom(maplibreMap.getZoom() + 1);
    const clamped = clampCenterToPhilippines(L.latLng(glCenter.lat, glCenter.lng), glZoom, map.getSize());
    camera.bearing = normalizeBearing(maplibreMap.getBearing());
    camera.pitch = normalizePitch(maplibreMap.getPitch());
    if (
      Math.abs(glCenter.lat - clamped.lat) > 1e-6 ||
      Math.abs(glCenter.lng - clamped.lng) > 1e-6
    ) {
      try {
        maplibreMap.jumpTo({ center: [clamped.lng, clamped.lat] });
      } catch (error) { /* GL torn down */ }
    }
    setLeafletView([clamped.lat, clamped.lng], glZoom);
  }

  // Camera commands -------------------------------------------------------

  function updateCameraUI() {
    if (els.compassNeedle) {
      const bearing = normalizeBearing(camera.bearing);
      const transform = bearing ? `rotate(${-bearing} 18 18)` : '';
      if (camera.lastNeedle !== transform) {
        camera.lastNeedle = transform;
        els.compassNeedle.setAttribute('transform', transform);
      }
    }
    if (els.tiltBtn) {
      const on = camera.pitch > 0.5;
      if (camera.lastTiltOn !== on) {
        camera.lastTiltOn = on;
        els.tiltBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        els.tiltBtn.classList.toggle('is-active', on);
        if (els.tiltBtn.hasAttribute('data-tooltip')) {
          els.tiltBtn.setAttribute('data-tooltip', on ? 'Flatten map' : 'Tilt map');
        }
      }
    }
    updateZoomDistanceLabel();
  }

  // Core camera move: Leaflet's logical view is set to the target up front
  // (so overlay math stays exact) while the GL camera animates there with
  // suppressSync blocking the plugin from snapping GL back mid-flight.
  function runGlCamera(centerLL, targetZoom, bearing, pitch, animate, durationMs, holdMs) {
    const z = clampZoom(targetZoom);
    const c = clampCenterToPhilippines(L.latLng(centerLL), z, map.getSize());
    camera.bearing = bearing;
    camera.pitch = pitch;
    const glCenter = maplibreMap.getCenter();
    const sameView =
      Math.abs(maplibreMap.getZoom() - (z - 1)) < 0.002 &&
      Math.abs(glCenter.lng - c.lng) < 1e-7 &&
      Math.abs(glCenter.lat - c.lat) < 1e-7 &&
      Math.abs(normalizeBearing(maplibreMap.getBearing()) - bearing) < 0.02 &&
      Math.abs(clampPitch(maplibreMap.getPitch()) - pitch) < 0.02;
    if (!animate || durationMs <= 0 || sameView) {
      setLeafletView([c.lat, c.lng], z);
      maplibreMap.jumpTo({ center: [c.lng, c.lat], zoom: z - 1, bearing, pitch });
      camera.suppressSync = false;
      camera.dirty = true;
      return;
    }
    camera.animToken += 1;
    const token = camera.animToken;
    camera.suppressSync = true;
    camera.holdUntil = Math.max(camera.holdUntil || 0, performance.now() + durationMs + (holdMs == null ? 120 : holdMs));
    setLeafletView([c.lat, c.lng], z);
    const finish = () => {
      if (camera.animToken !== token) return;
      camera.suppressSync = false;
      camera.dirty = true;
    };
    maplibreMap.once('moveend', finish);
    window.setTimeout(finish, durationMs + 400);
    maplibreMap.easeTo({
      center: [c.lng, c.lat],
      zoom: z - 1,
      bearing,
      pitch,
      duration: durationMs
    });
  }

  function cameraAnimateTo(centerLL, targetZoom, options) {
    if (!cameraAvailable()) return;
    const opts = options || {};
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    if (!camera.active) enterCameraSync();
    stopLeafletAnimations();
    stopCameraAnimations();
    const bearing = normalizeBearing(maplibreMap.getBearing());
    const pitch = clampPitch(maplibreMap.getPitch());
    const durationMs = Math.max(0, opts.durationMs || 0);
    const animate = opts.animate !== false && durationMs > 0 && !prefersReducedMotion;
    runGlCamera(centerLL, targetZoom, bearing, pitch, animate, durationMs, opts.holdMs);
    updateCameraUI();
    if (camera.active && !camera.syncing) syncOverlays();
  }

  // Smooth zoom around the map center while rotated/tilted.
  function cameraZoomTo(targetZoomLeaflet, options) {
    if (!cameraAvailable()) return;
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    if (camera.suppressSync) adoptGlCamera();
    if (!camera.active) enterCameraSync();
    const z = clampZoom(snapZoom(targetZoomLeaflet));
    const center = map.getCenter();
    const animate = !(options && options.animate === false);
    let durationMs = CAMERA_TUNING.zoomAnimMs;
    const raw = options && typeof options.duration === 'number' ? options.duration : null;
    if (raw != null) durationMs = raw > 20 ? raw : raw * 1000;
    cameraAnimateTo(center, z, { animate, durationMs });
  }

  // Fly equivalent used while rotated/tilted (GL animates; Leaflet state
  // snaps to the destination so subsequent overlay math stays exact).
  function cameraFlyTo(latlng, targetZoomLeaflet, options) {
    if (!cameraAvailable()) return;
    const ll = lngLatOf(latlng);
    const z = clampZoom(targetZoomLeaflet == null ? map.getZoom() : Number(targetZoomLeaflet));
    const animate = !(options && options.animate === false);
    let durationMs = CAMERA_TUNING.flyMs;
    const raw = options && typeof options.duration === 'number' ? options.duration : null;
    if (raw != null) durationMs = Math.max(0, raw > 20 ? raw : raw * 1000);
    cameraAnimateTo(ll, z, { animate, durationMs });
  }

  // Rotate/tilt only (compass + tilt buttons): keep the current center/zoom.
  function setCameraView(target, options) {
    if (!cameraAvailable()) return;
    leaveInitialOverview();
    const bearing = normalizeBearing(target.bearing || 0);
    const pitch = clampPitch(target.pitch || 0);
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    // If a GL flight is mid-air, freeze it where it is so the orientation
    // change starts from what the user actually sees.
    if (camera.suppressSync) adoptGlCamera();
    if (bearing !== 0 || pitch !== 0) enterCameraSync();
    const currentB = normalizeBearing(maplibreMap.getBearing());
    const currentP = clampPitch(maplibreMap.getPitch());
    camera.bearing = bearing;
    camera.pitch = pitch;
    if (Math.abs(currentB - bearing) < 0.02 && Math.abs(currentP - pitch) < 0.02) {
      maplibreMap.jumpTo({ bearing, pitch });
      updateCameraUI();
      if (bearing === 0 && pitch === 0) exitCameraSync();
      else camera.dirty = true;
      return;
    }
    stopLeafletAnimations();
    stopCameraAnimations();
    const animate = !(options && options.animate === false) && !prefersReducedMotion;
    const duration = options && typeof options.duration === 'number' ? Math.max(0, options.duration) : 450;
    const glCenter = maplibreMap.getCenter();
    const glZoom = maplibreMap.getZoom();
    if (animate && duration > 0) {
      camera.animToken += 1;
      const token = camera.animToken;
      camera.suppressSync = true;
      camera.holdUntil = Math.max(camera.holdUntil || 0, performance.now() + duration + 160);
      const finish = () => {
        if (camera.animToken !== token) return;
        camera.suppressSync = false;
        camera.dirty = true;
      };
      maplibreMap.once('moveend', finish);
      window.setTimeout(finish, duration + 400);
      maplibreMap.easeTo({
        center: [glCenter.lng, glCenter.lat],
        zoom: glZoom,
        bearing,
        pitch,
        duration
      });
    } else {
      maplibreMap.jumpTo({ bearing, pitch });
      updateCameraUI();
      if (bearing === 0 && pitch === 0) {
        exitCameraSync();
        return;
      }
      camera.dirty = true;
    }
    updateCameraUI();
  }

  // Pan the view by screen pixels (content shifts by dx, dy) at the current
  // rotation/tilt. Used for keyboard panning and popup auto-pan.
  function panCameraByScreen(dx, dy) {
    if (!cameraAvailable() || (!dx && !dy)) return;
    cancelPanInertia();
    cancelRotateInertia();
    if (camera.suppressSync) adoptGlCamera();
    const zoom = maplibreMap.getZoom() + 1;
    const bearing = normalizeBearing(maplibreMap.getBearing());
    const pitch = clampPitch(maplibreMap.getPitch());
    const rect = els.map.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const anchorLL = screenToLngLat(cx, cy);
    const center = jumpToAnchor(anchorLL, { x: cx + dx, y: cy + dy }, zoom, bearing, pitch);
    camera.bearing = bearing;
    camera.pitch = pitch;
    setLeafletView(center, zoom);
    camera.dirty = true;
  }

  // Native-equivalent map.panBy while rotated/tilted: the view slides by the
  // offset (content shifts by -offset), preserving bearing/pitch.
  function cameraPanBy(offset, options) {
    if (!cameraAvailable()) return;
    const pt = L.point(offset).round();
    if (!pt.x && !pt.y) {
      map.fire('moveend');
      return;
    }
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    if (camera.suppressSync) adoptGlCamera();
    const zoom = maplibreMap.getZoom() + 1;
    const bearing = normalizeBearing(maplibreMap.getBearing());
    const pitch = clampPitch(maplibreMap.getPitch());
    // panBy moves the view by `offset` screen pixels, i.e. the content slides
    // by -offset on screen regardless of rotation or tilt. Anchor the point
    // currently at the centre and solve for the camera that puts it at
    // centre - offset (perspective-correct).
    const rect = els.map.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const anchorLL = screenToLngLat(cx, cy);
    const target = jumpToAnchor(anchorLL, { x: cx - pt.x, y: cy - pt.y }, zoom, bearing, pitch);
    const animate = !(options && options.animate === false) && !prefersReducedMotion;
    const raw = options && typeof options.duration === 'number' ? options.duration : 0.25;
    const durationMs = Math.max(0, raw > 20 ? raw : raw * 1000);
    camera.bearing = bearing;
    camera.pitch = pitch;
    cameraAnimateTo(target, zoom, { animate, durationMs });
  }

  function resetMapCameraHard() {
    camera.animToken += 1;
    if (maplibreMap) {
      try { maplibreMap.stop(); } catch (error) { /* no animation running */ }
      try { maplibreMap.jumpTo({ bearing: 0, pitch: 0 }); } catch (error) { /* GL torn down */ }
    }
    camera.bearing = 0;
    camera.pitch = 0;
    camera.holdUntil = 0;
    camera.suppressSync = false;
    camera.animZoom = false;
    if (camera.active) {
      exitCameraSync();
    } else {
      clearCameraMotion();
      els.map.classList.remove('map-rotating', 'map-panning');
      restoreNativeOverlays();
    }
    updateCameraUI();
  }

  // Drag click suppression ------------------------------------------------

  function resetDragClickSuppression() {
    clearTimeout(camera.dragMovedTimer);
    camera.dragMovedTimer = 0;
    camera.dragMoved = false;
  }

  function markCameraDrag() {
    camera.dragMoved = true;
    clearTimeout(camera.dragMovedTimer);
    camera.dragMovedTimer = window.setTimeout(() => { camera.dragMoved = false; }, 400);
  }

  function isUiTarget(target) {
    return Boolean(target && typeof target.closest === 'function' && target.closest('.leaflet-popup, .leaflet-control'));
  }

  // Pan gestures (while the camera is rotated/tilted) ----------------------

  function startPanGesture(point, options) {
    if (!cameraAvailable()) return;
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    if (camera.suppressSync) adoptGlCamera();
    const zoom = maplibreMap.getZoom() + 1;
    camera.bearing = normalizeBearing(maplibreMap.getBearing());
    camera.pitch = clampPitch(maplibreMap.getPitch());
    camera.pan = {
      startX: point.x,
      startY: point.y,
      anchorLL: screenToLngLat(point.x, point.y),
      zoom,
      bearing: camera.bearing,
      pitch: camera.pitch,
      lastX: point.x,
      lastY: point.y,
      lastTime: performance.now(),
      samples: [],
      moved: false,
      touch: Boolean(options && options.touch),
      touchId: options && options.touchId != null ? options.touchId : null
    };
    resetDragClickSuppression();
  }

  function movePanGesture(point) {
    const pan = camera.pan;
    if (!pan) return;
    const now = performance.now();
    if (!pan.moved) {
      if (Math.abs(point.x - pan.startX) + Math.abs(point.y - pan.startY) <= CAMERA_TUNING.dragClickTolerance) {
        pan.lastTime = now;
        return;
      }
      pan.moved = true;
      pan.samples = [];
      leaveInitialOverview();
      state.followUserLocation = false;
      els.map.classList.add('map-panning');
      map.fire('dragstart');
    }
    markCameraDrag();
    const dx = point.x - pan.lastX;
    const dy = point.y - pan.lastY;
    const dt = Math.max(1, now - pan.lastTime);
    if (dx || dy) {
      // Anchor the grabbed geography under the pointer: exact panning in any
      // rotation/tilt, with no drift between the GL basemap and overlays.
      const center = jumpToAnchor(pan.anchorLL, point, pan.zoom, pan.bearing, pan.pitch);
      camera.bearing = pan.bearing;
      camera.pitch = pan.pitch;
      setLeafletView(center, pan.zoom);
      pan.samples.push({ dx, dy, dt, t: now });
      if (pan.samples.length > 8) pan.samples.shift();
    }
    pan.lastX = point.x;
    pan.lastY = point.y;
    pan.lastTime = now;
  }

  function endPanGesture(cancelled) {
    const pan = camera.pan;
    camera.pan = null;
    els.map.classList.remove('map-panning');
    if (!pan) return;
    if (pan.moved) map.fire('dragend');
    if (!pan.moved || cancelled || prefersReducedMotion) return;
    const now = performance.now();
    if (now - pan.lastTime > 90) return; // held still before release — no fling
    let vx = 0;
    let vy = 0;
    let dtSum = 0;
    for (let i = pan.samples.length - 1; i >= 0; i--) {
      const s = pan.samples[i];
      if (now - s.t > 120 || s.dt > 80) break;
      vx += s.dx;
      vy += s.dy;
      dtSum += s.dt;
    }
    if (dtSum <= 0) return;
    vx /= dtSum;
    vy /= dtSum;
    const speed = Math.hypot(vx, vy);
    if (speed < 0.06) return;
    const cap = CAMERA_TUNING.maxPanVelocity;
    if (speed > cap) {
      vx = (vx / speed) * cap;
      vy = (vy / speed) * cap;
    }
    startPanInertia(pan, vx, vy);
  }

  function startPanInertia(pan, vx, vy) {
    const pos = { x: pan.lastX, y: pan.lastY };
    let last = performance.now();
    const step = () => {
      camera.inertia = 0;
      if (!camera.active || !cameraAvailable()) return;
      if (camera.pan || camera.pinch || camera.rotate || camera.gesture) return;
      const now = performance.now();
      const dt = Math.min(40, Math.max(4, now - last));
      last = now;
      pos.x += vx * dt;
      pos.y += vy * dt;
      const center = jumpToAnchor(pan.anchorLL, pos, pan.zoom, pan.bearing, pan.pitch);
      camera.bearing = pan.bearing;
      camera.pitch = pan.pitch;
      setLeafletView(center, pan.zoom);
      const decay = Math.pow(CAMERA_TUNING.inertiaDecay, dt / 16.6667);
      vx *= decay;
      vy *= decay;
      if (Math.hypot(vx, vy) > CAMERA_TUNING.inertiaMin) {
        camera.inertia = requestAnimationFrame(step);
      }
    };
    camera.inertia = requestAnimationFrame(step);
  }

  // Rotate + tilt gesture (mouse: right-drag or Ctrl/⌘-drag) ----------------

  function startRotateGesture(e) {
    if (!cameraAvailable()) return;
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    if (camera.pinch || camera.gesture) return;
    enterCameraSync();
    adoptGlCamera();
    camera.rotate = {
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      lastTime: performance.now(),
      bearing: camera.bearing,
      pitch: camera.pitch,
      tilt: !e.shiftKey,
      moved: false,
      samples: []
    };
    resetDragClickSuppression();
    els.map.classList.add('map-rotating');
  }

  function updateRotateGesture(e) {
    const r = camera.rotate;
    if (!r) return;
    const dx = e.clientX - r.lastX;
    const dy = e.clientY - r.lastY;
    if (!dx && !dy) return;
    if (!r.moved) {
      if (Math.abs(e.clientX - r.startX) + Math.abs(e.clientY - r.startY) <= CAMERA_TUNING.dragClickTolerance) return;
      r.moved = true;
      r.samples = [];
      leaveInitialOverview();
    }
    const now = performance.now();
    const dt = Math.max(1, now - r.lastTime);
    r.lastX = e.clientX;
    r.lastY = e.clientY;
    r.lastTime = now;
    markCameraDrag();
    // Direct manipulation: dragging right spins the map clockwise (bearing
    // decreases); dragging up tilts toward the horizon (pitch increases).
    const dB = -(dx * CAMERA_TUNING.rotatePerPx);
    const dP = r.tilt ? (-dy * CAMERA_TUNING.tiltPerPx) : 0;
    r.bearing = normalizeBearing(r.bearing + dB);
    r.pitch = normalizePitch(r.pitch + dP);
    camera.bearing = r.bearing;
    camera.pitch = r.pitch;
    maplibreMap.jumpTo({ bearing: r.bearing, pitch: r.pitch });
    r.samples.push({ dB, dP, dt, t: now });
    if (r.samples.length > 8) r.samples.shift();
  }

  function endRotateGesture(cancelled) {
    const r = camera.rotate;
    camera.rotate = null;
    els.map.classList.remove('map-rotating');
    if (!r || !r.moved || cancelled || prefersReducedMotion) return;
    const now = performance.now();
    if (now - r.lastTime > 90) return;
    let vb = 0;
    let vp = 0;
    let dtSum = 0;
    for (let i = r.samples.length - 1; i >= 0; i--) {
      const s = r.samples[i];
      if (now - s.t > 120 || s.dt > 80) break;
      vb += s.dB;
      vp += s.dP;
      dtSum += s.dt;
    }
    if (dtSum <= 0) return;
    vb /= dtSum;
    vp /= dtSum;
    const speed = Math.hypot(vb, vp);
    if (speed < CAMERA_TUNING.rotateInertiaMin) return;
    const cap = CAMERA_TUNING.maxRotateVelocity;
    if (speed > cap) {
      vb = (vb / speed) * cap;
      vp = (vp / speed) * cap;
    }
    startRotateInertia(vb, vp);
  }

  function startRotateInertia(vb, vp) {
    let bearing = normalizeBearing(camera.bearing);
    let pitch = normalizePitch(camera.pitch);
    let last = performance.now();
    const step = () => {
      camera.rotateInertia = 0;
      if (!camera.active || !cameraAvailable()) return;
      if (camera.rotate || camera.pan || camera.pinch || camera.gesture) return;
      const now = performance.now();
      const dt = Math.min(40, Math.max(4, now - last));
      last = now;
      bearing = normalizeBearing(bearing + vb * dt);
      if ((pitch <= 0 && vp < 0) || (pitch >= cameraMaxPitch() && vp > 0)) vp = 0;
      pitch = normalizePitch(pitch + vp * dt);
      const decay = Math.pow(CAMERA_TUNING.rotateInertiaDecay, dt / 16.6667);
      vb *= decay;
      vp *= decay;
      camera.bearing = bearing;
      camera.pitch = pitch;
      maplibreMap.jumpTo({ bearing, pitch });
      if (Math.hypot(vb, vp) > CAMERA_TUNING.rotateInertiaMin) {
        camera.rotateInertia = requestAnimationFrame(step);
      }
    };
    camera.rotateInertia = requestAnimationFrame(step);
  }

  // Two-finger touch gesture: pinch zoom + twist rotate + vertical-drag tilt --

  function findTouch(touches, id) {
    if (id == null) return null;
    for (let i = 0; i < touches.length; i++) {
      if (touches[i].identifier === id) return touches[i];
    }
    return null;
  }

  function beginPinch(touches) {
    if (!cameraAvailable() || camera.pinch || touches.length < 2) return;
    leaveInitialOverview();
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
    endPanGesture(true);
    endRotateGesture(true);
    camera.gesture = null;
    enterCameraSync();
    releaseLeafletTouchZoomState();
    disableMapZoomSnap();
    adoptGlCamera();
    resetDragClickSuppression();
    const a = touches[0];
    const b = touches[1];
    const mid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    camera.pinch = {
      lastDist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
      lastAngle: Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX),
      lastMidY: mid.y,
      zoom: map.getZoom(),
      bearing: camera.bearing,
      pitch: camera.pitch,
      anchorPt: mid,
      anchorLL: screenToLngLat(mid.x, mid.y),
      touchIds: [a.identifier, b.identifier],
      travel: 0,
      moved: false
    };
  }

  // Re-anchor the pinch on a new finger pair without disturbing the camera
  // (happens when one of the two tracked fingers lifts and another lands).
  function reanchorPinch(touches) {
    const pinch = camera.pinch;
    if (!pinch || !touches || touches.length < 2) return;
    const a = touches[0];
    const b = touches[1];
    pinch.touchIds = [a.identifier, b.identifier];
    pinch.lastDist = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    pinch.lastAngle = Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX);
    pinch.lastMidY = (a.clientY + b.clientY) / 2;
    pinch.anchorPt = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    pinch.anchorLL = screenToLngLat(pinch.anchorPt.x, pinch.anchorPt.y);
    pinch.zoom = map.getZoom();
    pinch.bearing = camera.bearing;
    pinch.pitch = camera.pitch;
    pinch.travel = 0;
  }

  function updatePinch(touches) {
    const pinch = camera.pinch;
    if (!pinch || touches.length < 2) return;
    const a = touches[0];
    const b = touches[1];
    const prevDist = pinch.lastDist;
    const prevAngle = pinch.lastAngle;
    const prevMidY = pinch.lastMidY;
    const dist = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    const angle = Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX);
    const midY = (a.clientY + b.clientY) / 2;
    let dAngle = angle - prevAngle;
    dAngle = Math.atan2(Math.sin(dAngle), Math.cos(dAngle));
    const dy = prevMidY - midY; // positive when fingers move up
    // Deltas are measured before the reference values are overwritten.
    pinch.lastDist = dist;
    pinch.lastAngle = angle;
    pinch.lastMidY = midY;
    pinch.travel += Math.abs(dist - prevDist) + Math.abs(dAngle) * 90 + Math.abs(dy);
    if (!pinch.moved && pinch.travel > 3) {
      pinch.moved = true;
      leaveInitialOverview();
      markCameraDrag();
    }
    // Twisting clockwise (positive dAngle in screen coordinates) turns the
    // map clockwise, which decreases MapLibre's bearing.
    const zoom = clampZoom(pinch.zoom + Math.log(Math.max(0.05, dist / prevDist)) / Math.LN2);
    const bearing = normalizeBearing(pinch.bearing - (dAngle * 180) / Math.PI);
    const pitch = normalizePitch(pinch.pitch + dy * CAMERA_TUNING.touchTiltPerPx);
    pinch.zoom = zoom;
    pinch.bearing = bearing;
    pinch.pitch = pitch;
    camera.bearing = bearing;
    camera.pitch = pitch;
    const center = jumpToAnchor(pinch.anchorLL, pinch.anchorPt, zoom, bearing, pitch);
    setLeafletView(center, zoom);
  }

  function finishPinch(cancelled) {
    const pinch = camera.pinch;
    if (!pinch) return;
    camera.pinch = null;
    restoreMapZoomSnap();
    if (!cameraAvailable()) return;
    // Park the continuous zoom back onto the map's zoom grid (≤ half a step).
    const zNow = map.getZoom();
    const zSnap = clampZoom(snapZoom(zNow));
    const raw = map.getCenter();
    const c = clampCenterToPhilippines(raw, zSnap, map.getSize());
    const bearing = normalizeBearing(pinch.bearing);
    const pitch = normalizePitch(pinch.pitch);
    camera.bearing = bearing;
    camera.pitch = pitch;
    if (Math.abs(zSnap - zNow) > 0.001 || c.distanceTo(raw) > 0.01) {
      maplibreMap.jumpTo({ center: [c.lng, c.lat], zoom: zSnap - 1, bearing, pitch });
      setLeafletView(c, zSnap);
    }
    camera.dirty = true;
  }

  function onTouchStart(e) {
    if (!cameraAvailable()) return;
    if (e.touches.length >= 2) {
      if (e.cancelable) e.preventDefault();
      if (camera.pinch || isUiTarget(e.target)) return;
      beginPinch(e.touches);
      return;
    }
    if (e.touches.length === 1 && camera.active) {
      if (isUiTarget(e.target)) return;
      const t = e.touches[0];
      startPanGesture({ x: t.clientX, y: t.clientY }, { touch: true, touchId: t.identifier });
    }
  }

  function onTouchMove(e) {
    if (!cameraAvailable()) return;
    if (camera.pinch) {
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        updatePinch(e.touches);
      }
      return;
    }
    if (camera.pan && camera.pan.touch && e.touches.length === 1) {
      const t = findTouch(e.touches, camera.pan.touchId) || e.touches[0];
      movePanGesture({ x: t.clientX, y: t.clientY });
      // Prevent on the very first move that crosses the drag threshold so the
      // browser never claims the touch as a scroll (which would make all
      // following touchmoves uncancelable).
      if (camera.pan && camera.pan.moved && e.cancelable) e.preventDefault();
    }
  }

  function onTouchEnd(e) {
    if (!cameraAvailable()) return;
    const cancelled = e.type === 'touchcancel';
    if (camera.pinch) {
      if (e.touches.length >= 2) {
        // One tracked finger lifted but two remain — re-anchor on the pair.
        const stillTracked = camera.pinch.touchIds.every((id) => findTouch(e.touches, id));
        if (!stillTracked) reanchorPinch(e.touches);
        return;
      }
      finishPinch(cancelled);
      if (!cancelled && e.touches.length === 1 && camera.active && !isUiTarget(e.target)) {
        const t = e.touches[0];
        startPanGesture({ x: t.clientX, y: t.clientY }, { touch: true, touchId: t.identifier });
      }
      return;
    }
    if (camera.pan && camera.pan.touch) {
      if (e.touches.length === 0) {
        endPanGesture(cancelled);
        return;
      }
      // The tracked finger lifted while another remains: hand off cleanly.
      if (!findTouch(e.touches, camera.pan.touchId)) {
        endPanGesture(true);
        if (!cancelled && e.touches.length === 1 && camera.active && !isUiTarget(e.target)) {
          const t = e.touches[0];
          startPanGesture({ x: t.clientX, y: t.clientY }, { touch: true, touchId: t.identifier });
        }
      }
    }
  }

  // Smooth wheel / trackpad zoom around the pointer while rotated/tilted ---

  function onWheel(e) {
    if (!camera.active || !cameraAvailable()) return;
    e.preventDefault();
    if (camera.rotate || camera.pan || camera.pinch || camera.gesture) return;
    cancelPanInertia();
    cancelRotateInertia();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= 400;
    if (!Number.isFinite(dy) || dy === 0) return;
    const now = performance.now();
    const anchorPt = { x: e.clientX, y: e.clientY };
    let w = camera.wheel;
    if (!w) {
      stopCameraAnimations();
      disableMapZoomSnap();
      const current = maplibreMap.getZoom() + 1;
      w = camera.wheel = {
        target: current,
        current,
        bearing: normalizeBearing(maplibreMap.getBearing()),
        pitch: clampPitch(maplibreMap.getPitch()),
        anchorPt,
        anchorLL: screenToLngLat(anchorPt.x, anchorPt.y),
        lastEventAt: now,
        lastFrameAt: now,
        rafId: 0
      };
    } else {
      w.anchorPt = anchorPt;
      w.anchorLL = screenToLngLat(anchorPt.x, anchorPt.y);
      w.bearing = normalizeBearing(maplibreMap.getBearing());
      w.pitch = clampPitch(maplibreMap.getPitch());
    }
    w.lastEventAt = now;
    // One standard 100px wheel notch = wheelZoomStep zoom levels; trackpad /
    // ctrl-wheel pinch deltas accumulate smoothly toward the same target.
    const step = (-dy / 100) * CAMERA_TUNING.wheelZoomStep;
    const maxStep = CAMERA_TUNING.wheelZoomStep * 1.5;
    w.target = clampZoom(w.target + Math.max(-maxStep, Math.min(maxStep, step)));
    camera.bearing = w.bearing;
    camera.pitch = w.pitch;
    if (prefersReducedMotion) {
      // No eased zoom for reduced-motion users: jump straight to the snapped level.
      w.target = clampZoom(snapToStep(w.target, camera.savedZoomSnap || 0));
      w.current = w.target;
      const center = jumpToAnchor(w.anchorLL, w.anchorPt, w.current, w.bearing, w.pitch);
      camera.wheel = null;
      restoreMapZoomSnap();
      setLeafletView(center, w.current);
      camera.dirty = true;
      return;
    }
    if (!w.rafId) {
      w.lastFrameAt = now;
      w.rafId = requestAnimationFrame(wheelZoomStep);
    }
  }

  function wheelZoomStep(now) {
    const w = camera.wheel;
    if (!w || !camera.active || !cameraAvailable()) {
      if (w) cancelWheelZoom();
      return;
    }
    w.rafId = 0;
    const dt = Math.min(48, Math.max(4, now - w.lastFrameAt));
    w.lastFrameAt = now;
    const idle = now - w.lastEventAt > CAMERA_TUNING.wheelIdleMs;
    if (idle) {
      // Settle on the map's zoom grid once the wheel/trackpad gesture pauses.
      w.target = clampZoom(snapToStep(w.target, camera.savedZoomSnap || 0));
    }
    const k = 1 - Math.exp(-dt / CAMERA_TUNING.wheelSmoothingMs);
    const diff = w.target - w.current;
    if (Math.abs(diff) > 0.003) {
      w.current += diff * k;
      if (Math.abs(w.target - w.current) < 0.004) w.current = w.target;
      const center = jumpToAnchor(w.anchorLL, w.anchorPt, w.current, w.bearing, w.pitch);
      camera.bearing = w.bearing;
      camera.pitch = w.pitch;
      setLeafletView(center, w.current);
      w.rafId = requestAnimationFrame(wheelZoomStep);
      return;
    }
    if (!idle) {
      w.current = w.target;
      w.rafId = requestAnimationFrame(wheelZoomStep);
      return;
    }
    // Arrived on the settled target.
    w.current = w.target;
    const center = jumpToAnchor(w.anchorLL, w.anchorPt, w.current, w.bearing, w.pitch);
    camera.bearing = w.bearing;
    camera.pitch = w.pitch;
    camera.wheel = null;
    restoreMapZoomSnap();
    setLeafletView(center, w.current);
    camera.dirty = true;
  }

  // Safari trackpad pinch/rotate (GestureEvent) -----------------------------

  function endSafariGesture() {
    const g = camera.gesture;
    if (!g) return;
    camera.gesture = null;
    restoreMapZoomSnap();
    if (!cameraAvailable()) return;
    const zNow = map.getZoom();
    const zSnap = clampZoom(snapZoom(zNow));
    const raw = map.getCenter();
    const c = clampCenterToPhilippines(raw, zSnap, map.getSize());
    camera.bearing = normalizeBearing(maplibreMap.getBearing());
    camera.pitch = normalizePitch(maplibreMap.getPitch());
    if (Math.abs(zSnap - zNow) > 0.001 || c.distanceTo(raw) > 0.01) {
      maplibreMap.jumpTo({ center: [c.lng, c.lat], zoom: zSnap - 1, bearing: camera.bearing, pitch: camera.pitch });
      setLeafletView(c, zSnap);
    }
    camera.dirty = true;
  }

  function initSafariGestures() {
    els.map.addEventListener('gesturestart', (e) => {
      if (!cameraAvailable() || camera.pinch) return;
      e.preventDefault();
      leaveInitialOverview();
      cancelPanInertia();
      cancelRotateInertia();
      cancelWheelZoom();
      enterCameraSync();
      releaseLeafletTouchZoomState();
      disableMapZoomSnap();
      adoptGlCamera();
      resetDragClickSuppression();
      const rect = els.map.getBoundingClientRect();
      const pt = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      camera.gesture = {
        startZoom: map.getZoom(),
        startBearing: camera.bearing,
        startPitch: camera.pitch,
        anchorPt: pt,
        anchorLL: screenToLngLat(pt.x, pt.y),
        moved: false
      };
    }, { passive: false });

    els.map.addEventListener('gesturechange', (e) => {
      const g = camera.gesture;
      if (!g) return;
      e.preventDefault();
      const scale = Number(e.scale) || 1;
      const rotation = Number(e.rotation) || 0;
      if (!g.moved && (Math.abs(scale - 1) > 0.004 || Math.abs(rotation) > 0.25)) {
        g.moved = true;
        markCameraDrag();
      }
      const zoom = clampZoom(g.startZoom + Math.log2(Math.max(0.05, scale)));
      const bearing = normalizeBearing(g.startBearing - rotation);
      const pitch = clampPitch(g.startPitch);
      camera.bearing = bearing;
      camera.pitch = pitch;
      const center = jumpToAnchor(g.anchorLL, g.anchorPt, zoom, bearing, pitch);
      setLeafletView(center, zoom);
    }, { passive: false });

    els.map.addEventListener('gestureend', (e) => {
      e.preventDefault();
      endSafariGesture();
    }, { passive: false });
  }

  // Popup auto-pan while rotated/tilted -------------------------------------

  function patchPopupAutoPan() {
    if (!L.Popup || L.Popup.prototype.__wmCameraPatched) return;
    const originalAdjustPan = L.Popup.prototype._adjustPan;
    L.Popup.prototype._adjustPan = function () {
      if (!this._map) return;
      if (!camera.active || !cameraAvailable()) return originalAdjustPan.call(this);
      if (this.options && this.options.autoPan) camera.pendingAutoPan = true;
    };
    L.Popup.prototype.__wmCameraPatched = true;
  }

  function adjustOpenPopupPan() {
    if (!cameraAvailable() || !camera.active) return;
    const popup = map._popup;
    if (!popup || !popup._container || !popup._map || !popup.options.autoPan) return;
    const rect = popup._container.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const mapRect = els.map.getBoundingClientRect();
    const basePad = L.point(popup.options.autoPanPadding || [5, 5]);
    const padTL = L.point(popup.options.autoPanPaddingTopLeft || basePad);
    const padBR = L.point(popup.options.autoPanPaddingBottomRight || basePad);
    const left = mapRect.left + padTL.x;
    const top = mapRect.top + padTL.y;
    const right = mapRect.right - padBR.x;
    const bottom = mapRect.bottom - padBR.y;
    let dx = 0;
    let dy = 0;
    if (rect.left < left) dx = left - rect.left;
    else if (rect.right > right) dx = right - rect.right;
    if (rect.top < top) dy = top - rect.top;
    else if (rect.bottom > bottom) dy = bottom - rect.bottom;
    if (!dx && !dy) return;
    panCameraByScreen(dx, dy);
  }

  // Keyboard panning/zooming while rotated/tilted ---------------------------

  function onCameraKeyDown(e) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target;
    if (
      target &&
      ((target.isContentEditable) ||
        (target.tagName && /^(INPUT|TEXTAREA|SELECT|BUTTON|A|LABEL)$/.test(target.tagName)))
    ) return;
    const key = e.key;
    const panKey = key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
    const zoomKey = key === '+' || key === '=' || key === '-' || key === '_';
    // Arrow/zoom keys also drive Leaflet's native keyboard handler while the
    // camera is north-up; either way the user has taken control of the map.
    if (panKey || zoomKey) leaveInitialOverview();
    if (!camera.active || !cameraAvailable()) return;
    const stepPx = e.shiftKey ? 160 : 70;
    if (panKey) {
      e.preventDefault();
      const dx = key === 'ArrowLeft' ? stepPx : key === 'ArrowRight' ? -stepPx : 0;
      const dy = key === 'ArrowUp' ? stepPx : key === 'ArrowDown' ? -stepPx : 0;
      panCameraByScreen(dx, dy);
    } else if (key === '+' || key === '=') {
      e.preventDefault();
      cameraZoomTo(map.getZoom() + (map.options.zoomDelta || 0.5));
    } else if (key === '-' || key === '_') {
      e.preventDefault();
      cameraZoomTo(map.getZoom() - (map.options.zoomDelta || 0.5));
    }
  }

  function cancelActiveGestures() {
    if (camera.rotate) endRotateGesture(true);
    if (camera.pan) endPanGesture(true);
    if (camera.pinch) finishPinch(true);
    if (camera.gesture) endSafariGesture();
    cancelPanInertia();
    cancelRotateInertia();
    cancelWheelZoom();
  }

  // Input wiring ----------------------------------------------------------

  function initCameraInput() {
    // Correct every pointer->coordinate conversion while the camera is
    // rotated/tilted (clicks, pin drops, wheel anchoring, hit responses).
    const nativeMouseToContainerPoint = map.mouseEventToContainerPoint.bind(map);
    map.mouseEventToContainerPoint = function (e) {
      if (!camera.active || !cameraAvailable()) return nativeMouseToContainerPoint(e);
      const ll = screenToLngLat(e.clientX, e.clientY);
      const p = this.latLngToContainerPoint([ll.lat, ll.lng]);
      return L.point(p.x, p.y);
    };

    // Mouse: capture phase so Leaflet's native dragging never starts for
    // rotate/tilt (Ctrl/⌘ + drag or right-drag) or for pans while rotated.
    els.map.addEventListener('mousedown', (e) => {
      if (!cameraAvailable()) return;
      if (camera.rotate) endRotateGesture(true);
      if (camera.pan && !camera.pan.touch) endPanGesture(true);
      const rotateDrag = e.button === 2 || (e.button === 0 && (e.ctrlKey || e.metaKey));
      if (rotateDrag) {
        if (isUiTarget(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        startRotateGesture(e);
        return;
      }
      if (e.button === 0 && camera.active) {
        if (isUiTarget(e.target)) return;
        e.preventDefault();
        startPanGesture({ x: e.clientX, y: e.clientY });
      }
    }, true);

    window.addEventListener('mousemove', (e) => {
      if (camera.rotate) {
        if (e.buttons === 0) { endRotateGesture(false); return; }
        updateRotateGesture(e);
        return;
      }
      if (camera.pan && !camera.pan.touch) {
        if (e.buttons === 0) { endPanGesture(false); return; }
        movePanGesture({ x: e.clientX, y: e.clientY });
      }
    });

    window.addEventListener('mouseup', () => {
      if (camera.rotate) endRotateGesture(false);
      else if (camera.pan && !camera.pan.touch) endPanGesture(false);
    });

    window.addEventListener('blur', cancelActiveGestures);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) cancelActiveGestures();
    });

    els.map.addEventListener('contextmenu', (e) => {
      if (cameraAvailable()) e.preventDefault();
    });

    // Suppress the click that follows a camera drag (would drop a pin / open a popup).
    els.map.addEventListener('click', (e) => {
      if (camera.dragMoved) e.stopPropagation();
    }, true);

    els.map.addEventListener('dblclick', (e) => {
      if (camera.dragMoved) { e.stopPropagation(); return; }
      if (!camera.active || !cameraAvailable()) return;
      if (isUiTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      leaveInitialOverview();
      cameraZoomTo(map.getZoom() + (e.shiftKey ? -1 : 1));
    }, true);

    // Compass: reset to north-up, flat. Tilt: toggle the 3D view.
    if (els.compassBtn) {
      els.compassBtn.addEventListener('click', () => {
        setCameraView({ bearing: 0, pitch: 0, animate: true, duration: 520 });
      });
    }
    if (els.tiltBtn) {
      els.tiltBtn.addEventListener('click', () => {
        const bearing = maplibreMap ? normalizeBearing(maplibreMap.getBearing()) : camera.bearing;
        const tilted = (maplibreMap ? maplibreMap.getPitch() : camera.pitch) > 0.5;
        setCameraView({
          bearing,
          pitch: tilted ? 0 : Math.min(50, cameraMaxPitch()),
          animate: true,
          duration: 420
        });
      });
    }

    els.map.addEventListener('wheel', onWheel, { passive: false });

    els.map.addEventListener('touchstart', onTouchStart, { passive: false });
    els.map.addEventListener('touchmove', onTouchMove, { passive: false });
    els.map.addEventListener('touchend', onTouchEnd, { passive: false });
    els.map.addEventListener('touchcancel', onTouchEnd, { passive: false });

    initSafariGestures();
    els.map.addEventListener('keydown', onCameraKeyDown);
  }

  function initMapCamera() {
    if (!glLayer || !maplibreMap) return;
    leafletOriginals.setView = map.setView.bind(map);
    leafletOriginals.setZoom = map.setZoom.bind(map);
    leafletOriginals.flyTo = map.flyTo.bind(map);
    leafletOriginals.panBy = map.panBy.bind(map);

    // During GL-driven zoom/fly animations the plugin must not snap the GL
    // camera back to Leaflet's (already final) state — guard every path that
    // pushes Leaflet state into the GL map.
    const originalTransformGL = glLayer._transformGL;
    glLayer._transformGL = function (gl) {
      if (camera.suppressSync) return;
      originalTransformGL.call(this, gl);
    };
    const originalPinchZoom = glLayer._pinchZoom;
    glLayer._pinchZoom = function (e) {
      if (camera.suppressSync) return;
      originalPinchZoom.call(this, e);
    };

    // While the camera is rotated/tilted, Leaflet view changes run on the GL
    // camera (preserving bearing/pitch); north-up calls run the stock path.
    map.setView = function (center, zoom, options) {
      if (!viewState.applyingInitial) leaveInitialOverview();
      if (!camera.active || !cameraAvailable()) {
        return leafletOriginals.setView.call(this, center, zoom, options);
      }
      const targetZoom = clampZoom(snapZoom(zoom == null ? this.getZoom() : Number(zoom)));
      let ll = L.latLng(center);
      try {
        ll = this._limitCenter(ll, targetZoom, this.options.maxBounds) || ll;
      } catch (error) { /* keep the raw center */ }
      const panOpts = options && options.pan ? options.pan : null;
      const animate =
        !(options && options.animate === false) &&
        !(panOpts && panOpts.animate === false) &&
        !prefersReducedMotion;
      let durationMs = CAMERA_TUNING.flyMs;
      const rawDuration = options && typeof options.duration === 'number' ? options.duration
        : panOpts && typeof panOpts.duration === 'number' ? panOpts.duration : null;
      if (rawDuration != null) durationMs = rawDuration > 20 ? rawDuration : rawDuration * 1000;
      cameraAnimateTo(ll, targetZoom, { animate, durationMs });
      return this;
    };

    map.setZoom = function (zoom, options) {
      if (!camera.active || !cameraAvailable()) {
        return leafletOriginals.setZoom.call(this, zoom, options);
      }
      if (!Number.isFinite(Number(zoom))) return this;
      cameraZoomTo(Number(zoom), options);
      return this;
    };

    map.flyTo = function (center, zoom, options) {
      if (!viewState.applyingInitial) leaveInitialOverview();
      const targetZoom = clampZoom(zoom == null ? this.getZoom() : Number(zoom));
      const clamped = clampCenterToPhilippines(L.latLng(center), targetZoom, this.getSize());
      if (!camera.active || !cameraAvailable()) {
        return leafletOriginals.flyTo.call(this, clamped, targetZoom, options);
      }
      let ll = clamped;
      try {
        ll = this._limitCenter(ll, targetZoom, this.options.maxBounds) || ll;
      } catch (error) { /* keep the clamped center */ }
      const animate = !(options && options.animate === false) && !prefersReducedMotion;
      const rawDuration = options && typeof options.duration === 'number'
        ? options.duration
        : CAMERA_TUNING.flyMs / 1000;
      const durationMs = Math.max(0, rawDuration > 20 ? rawDuration : rawDuration * 1000);
      cameraAnimateTo(ll, targetZoom, { animate, durationMs });
      return this;
    };

    map.panBy = function (offset, options) {
      if (!viewState.applyingInitial) leaveInitialOverview();
      if (!camera.active || !cameraAvailable()) {
        return leafletOriginals.panBy.call(this, offset, options);
      }
      cameraPanBy(offset, options);
      return this;
    };

    // Leaflet repositions marker icons itself whenever a marker moves
    // (setLatLng / live GPS updates), a view reset fires or an icon is added.
    // On a rotated/tilted map that stock north-up math would drop the pin at
    // its unrotated spot for several frames until the next overlay sync, so a
    // moving bus appeared to jump/slide. Route every Leaflet marker placement
    // through the same upright GL projection so pins stay glued to their
    // anchor at all times. (All app markers are divIcons without shadows.)
    if (!L.Marker.prototype.__wmUprightPlacement) {
      const nativeMarkerSetPos = L.Marker.prototype._setPos;
      L.Marker.prototype._setPos = function (pos) {
        if (!camera.active || !cameraAvailable() || this._map !== map) {
          return nativeMarkerSetPos.call(this, pos);
        }
        const placed = placeMarkerUpright(this, maplibreMap, glContainerOffset(), map._getMapPanePos());
        if (!placed) return nativeMarkerSetPos.call(this, pos);
        // Bound popups/tooltips need one overlay sync on the next frame.
        camera.dirty = true;
      };
      L.Marker.prototype.__wmUprightPlacement = true;
    }

    // Overlays opened, closed or repositioned outside a GL render need a
    // sync on the next frame (flash-free: rAF runs before paint).
    map.on('popupopen tooltipopen layeradd layerremove viewreset', markCameraDirty);

    maplibreMap.on('render', onGlRender);
    patchPopupAutoPan();
    initCameraInput();
    updateCameraUI();
  }

  const BASEMAP_MODES = ['satellite', 'map'];
  const ESRI_SOURCE_ID = 'wm-esri-imagery';

  const basemap = {
    mode: BASEMAP_MODES.includes(CONFIG.defaultBasemap) ? CONFIG.defaultBasemap : 'satellite',
    styleData: null,
    satelliteStyle: null,
    attributionText: '',
    switching: false,
    token: 0,
    imageryErrors: 0,
    imageryHandled: false
  };

  let tileLoaded = false;
  let tileErrorCount = 0;
  let tileErrorNotified = false;
  let baseMapReady = false;
  let baseMapFallback = false;
  let vectorStyleLoaded = false;
  let glLayer = null;
  let maplibreMap = null;
  let rasterLayer = null;

  const TREE_SOURCE_ID = 'wm-trees';
  const TREE_LAYER_ID = 'wm-trees-layer';
  const TREE_ICON_ID = 'wm-tree';
  const EMPTY_TREE_DATA = { type: 'FeatureCollection', features: [] };
  const treeState = {
    source: null,
    layerReady: false,
    cache: new Map(),
    controller: null,
    requestId: 0,
    timer: null,
    activeKey: '',
    coverage: null,
    lastFetchAt: 0,
    backoffUntil: 0,
    failures: 0
  };

  /* ------------------------------------------------------------------------
     Satellite hybrid style: Esri World Imagery with a live OpenStreetMap
     overlay (roads, place and street labels, and colored POI markers)
     ------------------------------------------------------------------------ */

  const POI_TEXT_FIELD = [
    'case',
    ['has', 'name:nonlatin'],
    ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']],
    ['coalesce', ['get', 'name_en'], ['get', 'name']]
  ];

  // Google Maps–style POI categories and colors.
  const POI_ICON_GROUPS = [
    ['wm-poi-shop', ['shop', 'clothes', 'shoes', 'jewelry', 'electronics', 'mobile_phone', 'florist', 'furniture', 'books', 'newsagent', 'greengrocer', 'butcher', 'beverages', 'alcohol_shop', 'toys', 'gift', 'beauty', 'hairdresser', 'bicycle', 'hardware', 'stationery', 'variety_store', 'chemist', 'cosmetics', 'optician', 'computer', 'houseware', 'doityourself', 'garden_centre']],
    ['wm-poi-grocery', ['grocery', 'supermarket', 'convenience', 'marketplace', 'department_store', 'mall', 'general']],
    ['wm-poi-cafe', ['cafe', 'bakery', 'ice_cream', 'juice_bar', 'coffee']],
    ['wm-poi-food', ['restaurant', 'fast_food', 'bar', 'pub', 'beer', 'bistro', 'food_court']],
    ['wm-poi-health', ['hospital', 'clinic', 'doctors', 'dentist', 'pharmacy']],
    ['wm-poi-education', ['school', 'college', 'university', 'kindergarten', 'library']],
    ['wm-poi-park', ['park', 'garden', 'playground', 'attraction', 'viewpoint', 'beach', 'campsite', 'picnic_site', 'nature_reserve', 'theme_park', 'zoo', 'dog_park']],
    ['wm-poi-lodging', ['hotel', 'motel', 'hostel', 'guest_house', 'lodging', 'apartment', 'chalet']],
    ['wm-poi-transit', ['bus', 'rail', 'ferry_terminal', 'aerialway', 'taxi', 'charging_station']],
    ['wm-poi-fuel', ['fuel']],
    ['wm-poi-worship', ['place_of_worship', 'religion']],
    ['wm-poi-civic', ['town_hall', 'police', 'fire_station', 'post_office', 'courthouse', 'bank', 'office', 'government', 'community_centre', 'embassy', 'prison', 'museum', 'theatre', 'cinema', 'arts_centre', 'conference_centre', 'exhibition_centre', 'townhall']]
  ];

  const POI_ICON_SPECS = [
    { id: 'wm-poi-shop', color: '#2b7cf7', glyph: 'shop' },
    { id: 'wm-poi-grocery', color: '#2b7cf7', glyph: 'store' },
    { id: 'wm-poi-cafe', color: '#ff8a2b', glyph: 'cafe' },
    { id: 'wm-poi-food', color: '#ff8a2b', glyph: 'food' },
    { id: 'wm-poi-health', color: '#e5484d', glyph: 'health' },
    { id: 'wm-poi-education', color: '#5f7d99', glyph: 'education' },
    { id: 'wm-poi-park', color: '#22a35a', glyph: 'park' },
    { id: 'wm-poi-lodging', color: '#e2467a', glyph: 'lodging' },
    { id: 'wm-poi-transit', color: '#2b7cf7', glyph: 'transit' },
    { id: 'wm-poi-fuel', color: '#0d9488', glyph: 'fuel' },
    { id: 'wm-poi-worship', color: '#7c5cbf', glyph: 'worship' },
    { id: 'wm-poi-civic', color: '#64748b', glyph: 'civic' },
    { id: 'wm-poi-default', color: '#64748b', glyph: 'default' }
  ];

  // Classes that would otherwise appear at the default city view.
  const POI_CORE_CLASSES = [
    'college', 'university', 'hospital', 'clinic', 'town_hall', 'park', 'bus', 'rail',
    'ferry_terminal', 'fuel', 'grocery', 'cafe', 'lodging', 'hotel', 'hostel', 'restaurant',
    'attraction', 'beach', 'museum', 'library', 'cinema', 'theatre', 'place_of_worship',
    'pharmacy', 'shop'
  ];
  const POI_SPORT_NOISE = [
    'basketball', 'pitch', 'playground', 'parking', 'toilets', 'gate', 'swimming_pool',
    'athletics', 'multi', 'art_gallery', 'picnic_table', 'bench', 'waste_basket',
    'drinking_water', 'bbq', 'fire_hydrant', 'bicycle_parking', 'motorcycle_parking',
    'vending_machine', 'atm', 'shelter'
  ];
  const POI_FACILITY_NOISE = [
    'parking', 'toilets', 'gate', 'bench', 'waste_basket', 'drinking_water', 'bbq',
    'fire_hydrant', 'bicycle_parking', 'motorcycle_parking', 'vending_machine', 'atm',
    'picnic_table', 'shelter'
  ];

  const POI_GLYPHS = {
    shop(ctx) {
      // Filled shopping bag, like the reference "Toy's Store" marker.
      roundedRectPath(ctx, -5.8, -1.8, 11.6, 9.2, 1.9);
      ctx.fill();
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(0, -1.8, 3.3, Math.PI, 0);
      ctx.stroke();
    },
    store(ctx) {
      // Storefront with an awning.
      ctx.lineWidth = 1.5;
      roundedRectPath(ctx, -5.8, -0.6, 11.6, 7.2, 1.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-6.8, -5.2);
      ctx.lineTo(6.8, -5.2);
      ctx.lineTo(5.2, -1.4);
      ctx.lineTo(-5.2, -1.4);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-1.0, 1.2, 2.0, 5.4);
    },
    cafe(ctx) {
      // Coffee cup with handle and saucer.
      roundedRectPath(ctx, -5.0, -2.8, 9.2, 6.0, 1.6);
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(4.0, 0.1, 2.5, -Math.PI / 2, Math.PI / 2);
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-6.2, 4.9);
      ctx.lineTo(4.6, 4.9);
      ctx.stroke();
      ctx.lineWidth = 1.2;
      [-2.6, 0.4].forEach((x) => {
        ctx.beginPath();
        ctx.moveTo(x, -5.2);
        ctx.quadraticCurveTo(x + 1.5, -6.3, x, -7.4);
        ctx.stroke();
      });
    },
    food(ctx) {
      ctx.lineWidth = 1.4;
      [-4.4, -3.0, -1.6].forEach((x) => {
        ctx.beginPath();
        ctx.moveTo(x, -6.4);
        ctx.lineTo(x, -2.0);
        ctx.stroke();
      });
      ctx.beginPath();
      ctx.moveTo(-4.4, -2.0);
      ctx.quadraticCurveTo(-4.4, -0.5, -3.0, -0.5);
      ctx.quadraticCurveTo(-1.6, -0.5, -1.6, -2.0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-3.0, -0.5);
      ctx.lineTo(-3.0, 6.4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(2.0, -6.4);
      ctx.quadraticCurveTo(5.2, -5.0, 4.8, 0.2);
      ctx.lineTo(2.0, 0.2);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(3.3, 0.2);
      ctx.lineTo(3.3, 6.4);
      ctx.stroke();
    },
    health(ctx) {
      roundedRectPath(ctx, -5.6, -6.2, 3.0, 12.4, 0.9);
      ctx.fill();
      roundedRectPath(ctx, 2.6, -6.2, 3.0, 12.4, 0.9);
      ctx.fill();
      roundedRectPath(ctx, -2.5, -1.5, 5.0, 3.0, 0.6);
      ctx.fill();
    },
    education(ctx) {
      ctx.beginPath();
      ctx.moveTo(0, -6.8);
      ctx.lineTo(7.6, -3.2);
      ctx.lineTo(0, 0.4);
      ctx.lineTo(-7.6, -3.2);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-4.3, 0.0);
      ctx.lineTo(-4.3, 3.2);
      ctx.quadraticCurveTo(0, 6.2, 4.3, 3.2);
      ctx.lineTo(4.3, 0.0);
      ctx.lineTo(0, 1.9);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(6.0, -1.8);
      ctx.lineTo(6.0, 3.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(6.0, 4.2, 1.0, 0, Math.PI * 2);
      ctx.fill();
    },
    park(ctx) {
      ctx.fillRect(-1.0, 2.2, 2.0, 4.2);
      [[0, -2.8, 4.4], [-3.2, -0.6, 2.9], [3.2, -0.6, 2.9], [-1.9, 1.4, 2.5], [1.9, 1.4, 2.5]].forEach(([x, y, r]) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      });
    },
    lodging(ctx) {
      roundedRectPath(ctx, -6.4, -5.6, 1.9, 11.2, 0.8);
      ctx.fill();
      roundedRectPath(ctx, -6.4, 0.2, 12.8, 4.0, 1.2);
      ctx.fill();
      roundedRectPath(ctx, -4.2, -2.6, 4.2, 2.4, 1.0);
      ctx.fill();
      roundedRectPath(ctx, 4.9, 4.0, 1.9, 2.4, 0.7);
      ctx.fill();
      roundedRectPath(ctx, -6.4, 4.0, 1.9, 2.4, 0.7);
      ctx.fill();
    },
    transit(ctx) {
      ctx.lineWidth = 1.6;
      roundedRectPath(ctx, -5.8, -6.2, 11.6, 9.4, 2.2);
      ctx.stroke();
      roundedRectPath(ctx, -4.2, -4.8, 8.4, 3.5, 0.9);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-3.2, 5.0, 1.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(3.2, 5.0, 1.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-3.9, 1.4, 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(3.9, 1.4, 0.85, 0, Math.PI * 2);
      ctx.fill();
    },
    fuel(ctx) {
      ctx.lineWidth = 1.5;
      roundedRectPath(ctx, -5.4, -6.0, 7.6, 12.0, 1.6);
      ctx.stroke();
      roundedRectPath(ctx, -3.8, -4.2, 4.4, 3.4, 0.7);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(2.2, -3.0);
      ctx.quadraticCurveTo(5.9, -3.0, 5.9, 0.4);
      ctx.lineTo(5.9, 3.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(4.9, 4.2, 1.3, 0, Math.PI * 2);
      ctx.fill();
    },
    worship(ctx) {
      roundedRectPath(ctx, -1.1, -6.2, 2.2, 12.4, 0.5);
      ctx.fill();
      roundedRectPath(ctx, -4.2, -3.0, 8.4, 2.2, 0.5);
      ctx.fill();
    },
    civic(ctx) {
      ctx.beginPath();
      ctx.moveTo(-6.4, -2.4);
      ctx.lineTo(0, -6.2);
      ctx.lineTo(6.4, -2.4);
      ctx.closePath();
      ctx.fill();
      [-4.7, -1.1, 2.5].forEach((x) => {
        roundedRectPath(ctx, x, -1.3, 2.2, 5.2, 0.5);
        ctx.fill();
      });
      roundedRectPath(ctx, -6.4, 4.3, 12.8, 1.7, 0.5);
      ctx.fill();
    },
    default(ctx) {
      ctx.beginPath();
      ctx.arc(0, 0, 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  function roundedRectPath(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.arcTo(x + width, y, x + width, y + r, r);
    ctx.lineTo(x + width, y + height - r);
    ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
    ctx.lineTo(x + r, y + height);
    ctx.arcTo(x, y + height, x, y + height - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function createPoiIconData(spec) {
    const scale = 2;
    const size = 28;
    const canvas = document.createElement('canvas');
    canvas.width = size * scale;
    canvas.height = size * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(scale, scale);

    const center = size / 2;
    const outerRadius = 13.3;
    const discRadius = 11.6;

    // White outline ring with a soft drop shadow.
    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, outerRadius, 0, Math.PI * 2);
    ctx.shadowColor = 'rgba(2, 6, 23, 0.48)';
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1.3;
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    // Category color disc.
    ctx.beginPath();
    ctx.arc(center, center, discRadius, 0, Math.PI * 2);
    ctx.fillStyle = spec.color;
    ctx.fill();

    ctx.save();
    ctx.translate(center, center);
    ctx.scale(1.1, 1.1);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const glyph = POI_GLYPHS[spec.glyph] || POI_GLYPHS.default;
    glyph(ctx);
    ctx.restore();

    return { imageData: ctx.getImageData(0, 0, canvas.width, canvas.height), pixelRatio: scale };
  }

  function installSatelliteIcons() {
    if (!maplibreMap) return;
    POI_ICON_SPECS.forEach((spec) => {
      if (maplibreMap.hasImage(spec.id)) return;
      const data = createPoiIconData(spec);
      if (!data) return;
      try {
        maplibreMap.addImage(spec.id, data.imageData, { pixelRatio: data.pixelRatio });
      } catch (error) {
        // A style swap can race with image registration; the next style.load retries.
      }
    });
  }

  function buildPoiIconMatch() {
    const expression = ['match', ['get', 'class']];
    POI_ICON_GROUPS.forEach(([iconId, classes]) => {
      expression.push(classes, iconId);
    });
    expression.push('wm-poi-default');
    return expression;
  }

  function buildPoiLayers() {
    const pointFilter = ['match', ['geometry-type'], ['MultiPoint', 'Point'], true, false];
    const notClass = (classes) => ['!', ['match', ['get', 'class'], classes, true, false]];
    // Missing ranks are treated as unranked. Without the coalesce, comparing
    // null against a number makes MapLibre warn (and reject the feature).
    const rankAtMost = (max) => ['<=', ['coalesce', ['get', 'rank'], 99], max];

    const makeLayer = (id, minzoom, filter) => ({
      id,
      type: 'symbol',
      source: 'openmaptiles',
      'source-layer': 'poi',
      minzoom,
      filter: ['all', pointFilter, filter],
      layout: {
        'icon-image': buildPoiIconMatch(),
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.78, 14.75, 1.0, 17.5, 1.12],
        'icon-padding': 2,
        'text-field': POI_TEXT_FIELD,
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12, 11.5, 14.75, 13, 17.5, 14],
        'text-variable-anchor': ['left', 'right'],
        'text-radial-offset': 1.35,
        'text-justify': 'auto',
        'text-max-width': 9,
        'text-padding': 2,
        'symbol-sort-key': ['coalesce', ['get', 'rank'], 99]
      },
      paint: {
        'text-color': '#ffffff',
        'text-halo-color': 'rgba(10, 15, 25, 0.92)',
        'text-halo-width': 1.6,
        'text-halo-blur': 0.2
      }
    });

    return [
      // Default city-scale view: a curated set of key places (matches the reference density).
      makeLayer('wm-poi-top', 12.5, ['all', rankAtMost(4), ['match', ['get', 'class'], POI_CORE_CLASSES, true, false]]),
      // Closer zoom: next tier of POIs, schools and offices.
      makeLayer('wm-poi-mid', 15.2, ['all', rankAtMost(9), notClass(POI_SPORT_NOISE)]),
      // Detail view: remaining ranked services.
      makeLayer('wm-poi-detail', 15.9, ['all', rankAtMost(19), notClass(POI_FACILITY_NOISE)]),
      // Everything else when zoomed in close.
      makeLayer('wm-poi-all', 16.6, notClass(POI_FACILITY_NOISE))
    ];
  }

  function cloneStyle(style) {
    return JSON.parse(JSON.stringify(style));
  }

  function buildSatelliteStyle(baseStyle) {
    const style = cloneStyle(baseStyle);
    const baseLayers = Array.isArray(style.layers) ? style.layers : [];
    const layers = [];

    if (style.sources) {
      delete style.sources.ne2_shaded;
      style.sources[ESRI_SOURCE_ID] = {
        type: 'raster',
        tiles: [CONFIG.satelliteTileUrl],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 19,
        attribution: CONFIG.satelliteAttribution
      };
    }

    layers.push({
      id: 'wm-satellite-background',
      type: 'background',
      paint: { 'background-color': '#0c1b24' }
    });
    layers.push({
      id: ESRI_SOURCE_ID,
      type: 'raster',
      source: ESRI_SOURCE_ID,
      paint: {
        'raster-opacity': 1,
        'raster-fade-duration': 160,
        'raster-saturation': 0.26,
        'raster-contrast': 0.1,
        'raster-brightness-min': 0.025,
        'raster-brightness-max': 0.985
      }
    });

    // Google Maps–style hybrid road widths (MapLibre zoom; Leaflet zoom = map zoom + 1).
    const ramp = (stops, base = 1.2) => ['interpolate', ['exponential', base], ['zoom'], ...stops.flat()];
    const widened = (stops, extra) => stops.map(([z, w]) => [z, Math.max(0, Math.round((w + extra) * 100) / 100)]);

    const majorStops = [[11, 0], [12, 0.5], [13, 1.2], [14, 2.2], [14.75, 3.4], [15.5, 4.0], [16, 4.8], [17, 6.4], [18, 8.6], [20, 16]];
    const secondaryStops = [[11, 0], [12, 0.35], [13, 0.9], [14, 1.7], [14.75, 2.8], [15.5, 3.3], [16, 4.0], [17, 5.4], [18, 7.4], [20, 13]];
    const minorStops = [[12, 0], [12.5, 0.4], [13, 0.8], [13.5, 1.3], [14, 1.9], [14.75, 2.7], [15.5, 3.2], [16, 3.8], [17, 5.2], [18, 6.8], [20, 12]];
    const serviceStops = [[13.5, 0], [14, 0.4], [14.75, 1.3], [15.5, 1.8], [16, 2.2], [18, 4.6], [20, 9]];
    const linkStops = [[12.5, 0.5], [13.5, 1.1], [14.75, 2.3], [15.5, 2.7], [16, 3.3], [17, 4.8], [18, 6.6], [20, 12]];
    const pathStops = [[14, 0], [15, 0.8], [16, 1.4], [18, 3.0], [20, 6]];

    const ROAD_STYLES = {
      major: { stops: majorStops, caseExtra: 2.0, fill: '#f7d97d', opacity: 1, casing: 'rgba(35, 28, 10, 0.55)' },
      secondary: { stops: secondaryStops, caseExtra: 1.8, fill: '#e9edf0', opacity: 0.8, casing: 'rgba(8, 15, 26, 0.38)' },
      minor: { stops: minorStops, caseExtra: 1.7, fill: '#eef1f3', opacity: 0.58, casing: 'rgba(8, 15, 26, 0.34)' },
      service: { stops: serviceStops, caseExtra: 1.6, fill: '#e8edf0', opacity: 0.46, casing: 'rgba(8, 15, 26, 0.28)' },
      link: { stops: linkStops, caseExtra: 1.8, fill: '#f2e4b4', opacity: 0.95, casing: 'rgba(35, 28, 10, 0.5)' },
      path: { stops: pathStops, caseExtra: 0, fill: '#ffffff', opacity: 0.5, casing: null }
    };

    function roadKind(id) {
      if (/path_pedestrian/.test(id)) return 'path';
      if (/rail/.test(id)) return 'rail';
      if (/aeroway_/.test(id)) return 'aeroway';
      if (/casing$/.test(id)) {
        if (/trunk_primary|motorway(?!_link)/.test(id)) return 'casing-major';
        if (/secondary_tertiary/.test(id)) return 'casing-secondary';
        if (/service_track/.test(id)) return 'casing-service';
        if (/link/.test(id)) return 'casing-link';
        if (/minor|street/.test(id)) return 'casing-minor';
        return 'other';
      }
      if (/^(road|bridge)_(motorway|trunk_primary)$/.test(id)) return 'major';
      if (/^(road|bridge)_(secondary_tertiary)$/.test(id)) return 'secondary';
      if (/^(road|bridge)_(minor|street)$/.test(id)) return 'minor';
      if (/^(road|bridge)_(service_track)$/.test(id)) return 'service';
      if (/^(road|bridge)_(link|motorway_link)$/.test(id)) return 'link';
      return 'other';
    }

    // Symbols are placement-prioritised in reverse style order (later layers win collisions):
    // street names < small place labels < POIs < town/city labels, like Google Maps.
    const deferredSymbols = { street: [], minorPlace: [], water: [], majorPlace: [], other: [] };

    baseLayers.forEach((base) => {
      const id = base.id || '';

      if (base.type === 'background' || base.type === 'raster' || base.type === 'fill' || base.type === 'fill-extrusion') {
        return;
      }

      if (base.type === 'line') {
        if (/^(park_outline|waterway_|tunnel_|boundary_)/.test(id)) return;
        const kind = roadKind(id);
        if (kind === 'path') return; // footpaths are noise over satellite imagery at city scale
        if (kind === 'rail') return;

        const layer = cloneStyle(base);
        const paint = (layer.paint = Object.assign({}, layer.paint));

        if (kind === 'aeroway') {
          paint['line-color'] = 'rgba(255, 255, 255, 0.55)';
          paint['line-opacity'] = 0.6;
          layers.push(layer);
          return;
        }

        if (kind === 'other') {
          // Keep non-road linear details subtle (e.g. piers/barriers).
          if (typeof paint['line-color'] === 'string') paint['line-color'] = 'rgba(255, 255, 255, 0.55)';
          paint['line-opacity'] = Math.min(0.6, typeof paint['line-opacity'] === 'number' ? paint['line-opacity'] : 0.6);
          layers.push(layer);
          return;
        }

        if (kind.startsWith('casing-')) {
          const roadType = kind.slice('casing-'.length);
          const spec = ROAD_STYLES[roadType];
          if (!spec) return;
          paint['line-color'] = spec.casing;
          paint['line-width'] = ramp(widened(spec.stops, spec.caseExtra));
          paint['line-opacity'] = ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 1];
          layers.push(layer);
          return;
        }

        const spec = ROAD_STYLES[kind];
        paint['line-color'] = spec.fill;
        paint['line-opacity'] = spec.opacity;
        paint['line-width'] = ramp(spec.stops);
        delete paint['line-dasharray'];
        layers.push(layer);
        return;
      }

      if (base.type === 'symbol') {
        // OpenMapTiles POI layers are replaced by the custom Google-style layers appended below.
        if (/^poi_(r\d+|transit)$/.test(id)) return;
        if (/^road_one_way_arrow/.test(id) || id === 'waterway_line_label') return;

        const layer = cloneStyle(base);
        const layout = (layer.layout = Object.assign({}, layer.layout));
        const paint = (layer.paint = Object.assign({}, layer.paint || {}));

        if (/^highway-name-/.test(id)) {
          const isMajor = id === 'highway-name-major';
          layout['text-font'] = ['Noto Sans Bold'];
          layout['text-size'] = isMajor
            ? ['interpolate', ['linear'], ['zoom'], 12, 11.5, 14.75, 13.5, 17.5, 15]
            : ['interpolate', ['linear'], ['zoom'], 13, 11, 14.75, 12.5, 17.5, 13.5];
          layout['text-letter-spacing'] = 0.01;
          paint['text-color'] = '#ffffff';
          paint['text-halo-color'] = 'rgba(8, 14, 24, 0.9)';
          paint['text-halo-width'] = 1.5;
          paint['text-halo-blur'] = 0.2;
          if (id === 'highway-name-minor') layer.minzoom = 12.9;
          deferredSymbols.street.push(layer);
          return;
        }
        if (/^highway-shield/.test(id) || id === 'road_shield_us') {
          deferredSymbols.street.push(layer);
          return;
        }
        if (id === 'airport') {
          paint['text-color'] = '#ffffff';
          paint['text-halo-color'] = 'rgba(8, 14, 24, 0.88)';
          paint['text-halo-width'] = 1.4;
          deferredSymbols.street.push(layer);
          return;
        }
        if (/^water_name/.test(id)) {
          paint['text-color'] = '#e2ecf6';
          paint['text-halo-color'] = 'rgba(6, 18, 32, 0.82)';
          paint['text-halo-width'] = 1.3;
          paint['text-halo-blur'] = 0.25;
          deferredSymbols.water.push(layer);
          return;
        }
        if (/^label_/.test(id)) {
          paint['text-color'] = '#ffffff';
          paint['text-halo-color'] = 'rgba(8, 14, 24, 0.88)';
          paint['text-halo-width'] = 1.6;
          paint['text-halo-blur'] = 0.25;
          if (id === 'label_other' || id === 'label_village') {
            layout['text-font'] = ['Noto Sans Bold'];
            layout['text-transform'] = 'uppercase';
            layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 10, 9.5, 12.5, 10.5, 14.75, 12, 17.5, 13];
            layout['text-letter-spacing'] = 0.12;
            paint['text-halo-width'] = 1.3;
            deferredSymbols.minorPlace.push(layer);
            return;
          }
          if (id === 'label_town') {
            layout['text-font'] = ['Noto Sans Bold'];
            layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 8, 11.5, 11, 13.5, 14.75, 18, 17.5, 21];
            layout['text-letter-spacing'] = 0.02;
            paint['text-halo-width'] = 1.7;
            deferredSymbols.majorPlace.push(layer);
            return;
          }
          if (/^label_city/.test(id)) {
            layout['text-font'] = ['Noto Sans Bold'];
            layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 5, 12, 8, 14.5, 11, 18.5, 14, 22, 17, 27];
            deferredSymbols.majorPlace.push(layer);
            return;
          }
          if (/^label_country/.test(id)) {
            paint['text-halo-width'] = 1.6;
          }
          deferredSymbols.majorPlace.push(layer);
          return;
        }
        deferredSymbols.other.push(layer);
        return;
      }

      layers.push(cloneStyle(base));
    });

    layers.push(
      ...deferredSymbols.street,
      ...deferredSymbols.minorPlace,
      ...deferredSymbols.water,
      ...buildPoiLayers(),
      ...deferredSymbols.majorPlace,
      ...deferredSymbols.other
    );

    style.layers = layers;
    return style;
  }

  function sanitizeStyleFilters(style) {
    // OpenFreeMap filters compare optional numeric properties (e.g. ref_length,
    // rank) directly against numbers. When a feature lacks the property,
    // MapLibre logs a warning for every comparison, so substitute a neutral
    // value (0 for rank, large for lengths such as ref_length).
    const isNumericCompare = (node) =>
      Array.isArray(node) &&
      node.length === 3 &&
      (node[0] === '<' || node[0] === '<=' || node[0] === '>' || node[0] === '>=');
    const walk = (node) => {
      if (!Array.isArray(node)) return node;
      if (isNumericCompare(node)) {
        return [
          node[0],
          ...node.slice(1).map((arg) =>
            Array.isArray(arg) && arg[0] === 'get'
              ? ['coalesce', arg, arg[1] === 'rank' ? 0 : 999]
              : walk(arg)
          )
        ];
      }
      return node.map(walk);
    };
    (style.layers || []).forEach((layer) => {
      if (layer && layer.filter) layer.filter = walk(layer.filter);
    });
    return style;
  }

  function fetchBaseStyle() {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 9000);
    return fetch(CONFIG.vectorStyleUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      referrerPolicy: 'strict-origin-when-cross-origin'
    })
      .then((response) => {
        if (!response.ok) throw new Error(`Style request failed (${response.status})`);
        return response.json();
      })
      .then((style) => {
        if (!style || !Array.isArray(style.layers) || !style.sources) {
          throw new Error('Style response is invalid');
        }
        return sanitizeStyleFilters(style);
      })
      .finally(() => window.clearTimeout(timer));
  }

  function attributionFor(mode) {
    return mode === 'satellite' ? CONFIG.satelliteAttribution : CONFIG.vectorAttribution;
  }

  function updateBasemapUI() {
    const satellite = basemap.mode === 'satellite';
    if (els.basemapSatellite) {
      els.basemapSatellite.classList.toggle('is-active', satellite);
      els.basemapSatellite.setAttribute('aria-pressed', String(satellite));
    }
    if (els.basemapStreet) {
      els.basemapStreet.classList.toggle('is-active', !satellite);
      els.basemapStreet.setAttribute('aria-pressed', String(!satellite));
    }
    if (els.basemapSwitch) {
      els.basemapSwitch.classList.toggle('is-busy', basemap.switching);
      els.basemapSwitch.setAttribute('aria-busy', String(basemap.switching));
    }
    document.body.dataset.basemap = basemap.mode;
  }

  function setAttributionText(text) {
    const next = text || '';
    if (next === basemap.attributionText) return;
    const control = map.attributionControl;
    if (control && basemap.attributionText) control.removeAttribution(basemap.attributionText);
    if (control && next) control.addAttribution(next);
    basemap.attributionText = next;
    if (control && typeof control._update === 'function') control._update();
  }

  function handleStyleLoad() {
    if (!maplibreMap) return;
    vectorStyleLoaded = true;
    // The style is ready and the first tiles are being drawn; don't keep the
    // loader up (or fall back) just because a slow third-party tile request is
    // still finishing.
    markBaseMapReady();
    if (basemap.mode === 'satellite') {
      teardownTreeOverlay();
      installSatelliteIcons();
    } else {
      setupTreeOverlay();
    }
  }

  function handleGlError(event) {
    if (baseMapFallback) return;
    if (!vectorStyleLoaded) {
      if (!baseMapReady) activateRasterFallback();
      return;
    }
    if (!event || basemap.mode !== 'satellite' || basemap.imageryHandled) return;
    const sourceId = event.sourceId || '';
    const message = String((event.error && event.error.message) || '');
    const isImageryError =
      sourceId === ESRI_SOURCE_ID || /arcgisonline|World_Imagery|wm-esri-imagery/i.test(message);
    if (!isImageryError) return;
    basemap.imageryErrors += 1;
    if (basemap.imageryErrors < 4) return;
    basemap.imageryHandled = true;
    setBasemapMode('map');
    showToast('Satellite imagery could not be loaded, so the street map is shown instead.', 'error');
  }

  function startBasemapSwitch(mode) {
    const token = ++basemap.token;
    basemap.switching = true;
    basemap.imageryErrors = 0;
    basemap.imageryHandled = false;
    vectorStyleLoaded = true;
    updateBasemapUI();

    if (mode === 'map') resetTreeState();
    else teardownTreeOverlay();

    const nextStyle = mode === 'satellite' ? basemap.satelliteStyle : basemap.styleData;
    if (!nextStyle) {
      finishBasemapSwitch(token);
      return;
    }

    maplibreMap.setStyle(cloneStyle(nextStyle));
    setAttributionText(attributionFor(mode));
    if (map.attributionControl && map.attributionControl._update) map.attributionControl._update();

    const finish = () => finishBasemapSwitch(token);
    maplibreMap.once('idle', finish);
    window.setTimeout(finish, 5000);
  }

  function finishBasemapSwitch(token) {
    if (token !== basemap.token || !basemap.switching) return;
    basemap.switching = false;
    updateBasemapUI();
    if (basemap.mode === 'satellite') installSatelliteIcons();
    else {
      setupTreeOverlay();
      scheduleTreeUpdate(120);
    }
  }

  function setBasemapMode(mode) {
    if (!BASEMAP_MODES.includes(mode) || basemap.switching) return;
    if (mode === basemap.mode) return;
    basemap.mode = mode;
    updateBasemapUI();
    if (baseMapFallback || !maplibreMap || !basemap.styleData) return;
    startBasemapSwitch(mode);
  }

  function hideMapLoading() {
    els.mapLoading.classList.add('is-hidden');
  }

  function markBaseMapReady() {
    if (baseMapReady) return;
    baseMapReady = true;
    tileLoaded = true;
    hideMapLoading();
  }

  function canUseVectorMap() {
    if (!window.maplibregl || typeof L.maplibreGL !== 'function') return false;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      if (!gl) return false;
      const loseContext = gl.getExtension('WEBGL_lose_context');
      if (loseContext) loseContext.loseContext();
      return true;
    } catch (error) {
      return false;
    }
  }

  function activateRasterFallback() {
    if (baseMapFallback || baseMapReady) return;
    baseMapFallback = true;
    basemap.switching = false;
    teardownTreeOverlay();
    document.body.classList.add('is-raster-fallback');
    // Rotation/tilt needs the GL camera — restore the stock north-up map.
    resetMapCameraHard();
    updateBasemapUI();

    if (glLayer) {
      try {
        map.removeLayer(glLayer);
      } catch (error) {
        // Ignore cleanup errors and continue with the raster fallback.
      }
      glLayer = null;
      maplibreMap = null;
    }

    setAttributionText('');
    rasterLayer = createOsmTileLayer();
    rasterLayer.once('tileload', markBaseMapReady);
    rasterLayer.on('tileerror', () => {
      tileErrorCount += 1;
      if (!tileLoaded && tileErrorCount >= 4 && !tileErrorNotified) {
        tileErrorNotified = true;
        hideMapLoading();
        showToast('Map tiles could not be loaded. Check your internet connection, then reload the page.', 'error');
      }
    });
    rasterLayer.addTo(map);
  }

  async function startBaseMap() {
    updateBasemapUI();
    if (!canUseVectorMap()) {
      activateRasterFallback();
      return;
    }

    const startToken = ++basemap.token;
    let styleData;
    try {
      styleData = await fetchBaseStyle();
    } catch (error) {
      if (startToken === basemap.token) activateRasterFallback();
      return;
    }
    if (startToken !== basemap.token || baseMapFallback) return;

    basemap.styleData = styleData;
    basemap.satelliteStyle = buildSatelliteStyle(styleData);

    try {
      const initialStyle = basemap.mode === 'satellite' ? basemap.satelliteStyle : basemap.styleData;
      glLayer = L.maplibreGL({
        style: cloneStyle(initialStyle),
        // The Leaflet attribution control is disabled for this app.
        attributionControl: false
      }).addTo(map);
      maplibreMap = glLayer.getMaplibreMap();
      initMapCamera();
      window.__WM_DEBUG__ = { map, getGl: () => maplibreMap, basemap, camera };
    } catch (error) {
      glLayer = null;
      maplibreMap = null;
      activateRasterFallback();
      return;
    }

    setAttributionText(attributionFor(basemap.mode));

    maplibreMap.on('style.load', handleStyleLoad);
    maplibreMap.on('load', () => {
      if (baseMapFallback || baseMapReady) return;
      markBaseMapReady();
    });
    maplibreMap.on('error', handleGlError);

    window.setTimeout(() => {
      if (!baseMapFallback && !baseMapReady && startToken === basemap.token) activateRasterFallback();
    }, 12000);
  }

  function createTreeIconData() {
    const scale = 2;
    const size = 32;
    const canvas = document.createElement('canvas');
    canvas.width = size * scale;
    canvas.height = size * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(scale, scale);

    // Trunk
    ctx.fillStyle = '#7a4a21';
    ctx.beginPath();
    ctx.moveTo(14.3, 19.2);
    ctx.lineTo(17.7, 19.2);
    ctx.lineTo(18.7, 29.4);
    ctx.lineTo(13.3, 29.4);
    ctx.closePath();
    ctx.fill();

    const drawLobes = (lobes, color) => {
      ctx.fillStyle = color;
      lobes.forEach(([x, y, r]) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      });
    };

    // Canopy shadow, main foliage, then sunlit highlights.
    drawLobes(
      [[16, 11.2, 7.6], [10.2, 14.4, 5.6], [21.8, 14.4, 5.6], [12.1, 18, 5.8], [19.9, 18, 5.8]],
      '#2e7d3b'
    );
    drawLobes(
      [[15.5, 10.3, 6], [10.5, 13.5, 4.2], [20.9, 13.5, 4.2], [12.6, 17, 4.4], [19.4, 17, 4.4]],
      '#47a34f'
    );
    drawLobes(
      [[13.4, 9.6, 2.7], [18.8, 11.1, 2.2], [10.5, 13.3, 1.7], [15.4, 14.8, 1.6]],
      '#7bc868'
    );

    return { imageData: ctx.getImageData(0, 0, canvas.width, canvas.height), pixelRatio: scale };
  }

  function setupTreeOverlay() {
    if (!maplibreMap || treeState.layerReady || basemap.mode !== 'map' || baseMapFallback) return;
    const icon = createTreeIconData();
    if (!icon) return;

    if (!maplibreMap.hasImage(TREE_ICON_ID)) {
      maplibreMap.addImage(TREE_ICON_ID, icon.imageData, { pixelRatio: icon.pixelRatio });
    }
    if (!maplibreMap.getSource(TREE_SOURCE_ID)) {
      maplibreMap.addSource(TREE_SOURCE_ID, { type: 'geojson', data: EMPTY_TREE_DATA });
    }
    if (!maplibreMap.getLayer(TREE_LAYER_ID)) {
      const style = maplibreMap.getStyle();
      const styleLayers = (style && style.layers) || [];
      const firstSymbol = styleLayers.find((layer) => layer.type === 'symbol');
      const beforeId = firstSymbol && maplibreMap.getLayer(firstSymbol.id) ? firstSymbol.id : undefined;
      maplibreMap.addLayer(
        {
          id: TREE_LAYER_ID,
          type: 'symbol',
          source: TREE_SOURCE_ID,
          minzoom: 15.5,
          layout: {
            'icon-image': TREE_ICON_ID,
            'icon-size': ['interpolate', ['linear'], ['zoom'], 16, 0.56, 17, 0.68, 18, 0.78],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true
          }
        },
        beforeId
      );
    }

    treeState.source = maplibreMap.getSource(TREE_SOURCE_ID);
    treeState.layerReady = true;
    scheduleTreeUpdate(150);
  }

  function cancelTreeRequest() {
    treeState.requestId += 1;
    if (treeState.controller) {
      treeState.controller.abort();
      treeState.controller = null;
    }
  }

  function resetTreeState() {
    cancelTreeRequest();
    if (treeState.timer) {
      window.clearTimeout(treeState.timer);
      treeState.timer = null;
    }
    treeState.layerReady = false;
    treeState.source = null;
    treeState.activeKey = '';
    treeState.coverage = null;
  }

  function teardownTreeOverlay() {
    resetTreeState();
    if (!maplibreMap) return;
    try {
      if (maplibreMap.getLayer(TREE_LAYER_ID)) maplibreMap.removeLayer(TREE_LAYER_ID);
      if (maplibreMap.getSource(TREE_SOURCE_ID)) maplibreMap.removeSource(TREE_SOURCE_ID);
    } catch (error) {
      // The style swap already removed the overlay.
    }
  }

  function scheduleTreeUpdate(delay = 400) {
    if (!treeState.layerReady || !maplibreMap || basemap.mode !== 'map') return;
    if (treeState.timer) window.clearTimeout(treeState.timer);
    treeState.timer = window.setTimeout(() => {
      treeState.timer = null;
      updateTreesForView();
    }, delay);
  }

  function updateTreesForView() {
    if (!treeState.layerReady || !treeState.source || !maplibreMap || baseMapFallback || basemap.mode !== 'map') return;

    if (map.getZoom() < CONFIG.treeMinZoom) {
      if (treeState.controller) cancelTreeRequest();
      treeState.activeKey = '';
      treeState.coverage = null;
      treeState.source.setData(EMPTY_TREE_DATA);
      return;
    }

    const bounds = map.getBounds();
    const view = {
      south: Math.max(-85, bounds.getSouth()),
      west: Math.max(-180, bounds.getWest()),
      north: Math.min(85, bounds.getNorth()),
      east: Math.min(180, bounds.getEast())
    };
    if (!(view.north > view.south && view.east > view.west)) return;

    // Reuse the current overlay while the view stays inside the fetched area.
    const covered = treeState.coverage;
    if (
      covered &&
      view.south >= covered.south &&
      view.west >= covered.west &&
      view.north <= covered.north &&
      view.east <= covered.east
    ) {
      return;
    }

    // Fetch a padded area so small pans and zooming in don't trigger new queries.
    const latPad = (view.north - view.south) * 0.3;
    const lngPad = (view.east - view.west) * 0.3;
    const queryBounds = {
      south: Math.max(-85, view.south - latPad),
      west: Math.max(-180, view.west - lngPad),
      north: Math.min(85, view.north + latPad),
      east: Math.min(180, view.east + lngPad)
    };
    const key = [queryBounds.south, queryBounds.west, queryBounds.north, queryBounds.east]
      .map((value) => value.toFixed(4))
      .join(',');
    if (key === treeState.activeKey) return;

    const cached = treeState.cache.get(key);
    if (cached) {
      if (treeState.controller) cancelTreeRequest();
      treeState.activeKey = key;
      treeState.coverage = queryBounds;
      treeState.source.setData(cached);
      return;
    }

    const now = Date.now();
    if (now < treeState.backoffUntil) {
      // A pan can replace the retry timer, so reschedule while backing off.
      scheduleTreeUpdate(Math.min(treeState.backoffUntil - now + 100, 65000));
      return;
    }
    if (now - treeState.lastFetchAt < 2500) {
      scheduleTreeUpdate(2500 - (now - treeState.lastFetchAt));
      return;
    }

    treeState.lastFetchAt = now;
    treeState.activeKey = key;
    cancelTreeRequest();
    const requestId = treeState.requestId;
    const controller = new AbortController();
    treeState.controller = controller;

    const query =
      '[out:json][timeout:8];' +
      `node["natural"="tree"](${queryBounds.south.toFixed(5)},${queryBounds.west.toFixed(5)},${queryBounds.north.toFixed(5)},${queryBounds.east.toFixed(5)});` +
      `out skel qt ${CONFIG.treeLimit};`;

    fetch(`${CONFIG.overpassUrl}?data=${encodeURIComponent(query)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      referrerPolicy: 'strict-origin-when-cross-origin'
    })
      .then((response) => {
        if (!response.ok) {
          const error = new Error(`Overpass request failed (${response.status})`);
          error.status = response.status;
          throw error;
        }
        return response.json();
      })
      .then((data) => {
        if (requestId !== treeState.requestId) return;
        treeState.controller = null;
        const elements = data && Array.isArray(data.elements) ? data.elements : [];
        const features = elements
          .filter((item) => item && Number.isFinite(item.lat) && Number.isFinite(item.lon))
          .map((item) => ({
            type: 'Feature',
            properties: { id: item.id },
            geometry: { type: 'Point', coordinates: [item.lon, item.lat] }
          }));
        const collection = { type: 'FeatureCollection', features };
        treeState.cache.set(key, collection);
        if (treeState.cache.size > 12) {
          treeState.cache.delete(treeState.cache.keys().next().value);
        }
        treeState.coverage = queryBounds;
        treeState.failures = 0;
        treeState.backoffUntil = 0;
        treeState.source.setData(collection);
      })
      .catch((error) => {
        if (error && error.name === 'AbortError') return;
        if (requestId === treeState.requestId) {
          treeState.controller = null;
          treeState.activeKey = '';
          const status = error && error.status;
          const baseDelay = status === 429 ? 30000 : status >= 500 || !status ? 8000 : 15000;
          const delay = Math.min(60000, baseDelay * 2 ** Math.min(treeState.failures, 2));
          treeState.failures += 1;
          treeState.backoffUntil = Date.now() + delay;
          treeState.source.setData(EMPTY_TREE_DATA);
          scheduleTreeUpdate(delay + 150);
        }
      });
  }

  setupPhilippinesPanLimits();
  applyInitialView();
  // Defer one microtask so the module's `state` declaration below is
  // initialised before the basemap fallback can synchronously touch the UI.
  queueMicrotask(startBaseMap);
  map.on('moveend', () => scheduleTreeUpdate());

  /* ------------------------------------------------------------------------
     Shared state
     ------------------------------------------------------------------------ */

  const state = {
    mode: null, // null | 'pin' | 'pick-origin' | 'pick-destination'
    focusToken: 0,
    directionsOpen: false,
    locating: false,
    locateToken: 0,
    locateAuto: false,
    locateFocus: true,
    pendingLocateManual: false,
    followSuspendedUntil: 0,
    zoomDistanceText: '',
    zoomDistanceMeters: 0,
    topController: null,
    topResults: [],
    searchMarker: null,
    userMarker: null,
    userAccuracy: null,
    userLatLng: null,
    userAccuracyValue: null,
    userPopupUpdate: null,
    lastLocationAt: 0,
    locationWatchId: null,
    locationWatchErrorShown: false,
    followUserLocation: false,
    locationListeners: [],
    locationErrorListeners: [],
    pinCounter: 0,
    pins: new Map(),
    toastTimer: null,
    route: {
      origin: null,
      destination: null,
      status: 'idle', // idle | loading | success | error
      data: null,
      controller: null,
      requestId: 0
    }
  };

  const fields = {
    origin: null,
    destination: null
  };

  /* ------------------------------------------------------------------------
     Small DOM + formatting helpers
     ------------------------------------------------------------------------ */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function createIcon(name, className = '') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', `icon${className ? ` ${className}` : ''}`);
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  }

  function createSpinner() {
    const spinner = el('span', 'spinner');
    spinner.setAttribute('aria-hidden', 'true');
    return spinner;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function coordinateText(latlng) {
    return `${latlng.lat.toFixed(6)}, ${latlng.lng.toFixed(6)}`;
  }

  function coordinateParts(latlng) {
    return {
      lat: latlng.lat.toFixed(6),
      lng: latlng.lng.toFixed(6)
    };
  }

  function formatDistance(meters) {
    const value = Number(meters);
    if (!Number.isFinite(value) || value < 0) return '—';
    const roundedMeters = Math.round(value / 10) * 10;
    if (value < 1000 && roundedMeters < 1000) {
      return `${Math.max(10, roundedMeters)} m`;
    }
    const km = value / 1000;
    if (km >= 100) return `${Math.round(km).toLocaleString('en-US')} km`;
    return `${km.toFixed(1)} km`;
  }

  function formatDuration(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value < 0) return '—';
    const totalMinutes = Math.max(1, Math.round(value / 60));
    if (totalMinutes < 60) return `${totalMinutes} min`;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours < 24) return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
    const days = Math.floor(hours / 24);
    const remainder = hours % 24;
    return remainder ? `${days} d ${remainder} hr` : `${days} d`;
  }

  function formatAccuracy(meters) {
    if (meters === null || meters === undefined || meters === '') return 'Accuracy unavailable';
    const value = Number(meters);
    if (!Number.isFinite(value) || value < 0) return 'Accuracy unavailable';
    if (value >= 1000) return `Accurate to about ±${(value / 1000).toFixed(1)} km`;
    return `Accurate to about ±${Math.max(1, Math.round(value))} m`;
  }

  function safeText(value, fallback = '') {
    return typeof value === 'string' && value.trim() ? value.trim() : fallback;
  }

  async function copyCoordinates(latlng) {
    const text = coordinateText(latlng);
    let copied = false;

    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (error) {
        copied = false;
      }
    }

    if (!copied) {
      try {
        const helper = el('textarea');
        helper.value = text;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.top = '-1000px';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        copied = document.execCommand('copy');
        helper.remove();
      } catch (error) {
        copied = false;
      }
    }

    if (copied) {
      showToast('Coordinates copied to clipboard.', 'success');
    } else {
      showToast('Could not copy automatically. The coordinates are shown in the popup.', 'error');
    }
  }

  /* ------------------------------------------------------------------------
     Toast + map modes
     ------------------------------------------------------------------------ */

  function showToast(message, type = 'info') {
    const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info';
    window.clearTimeout(state.toastTimer);
    els.toastIcon.replaceChildren(createIcon(iconName));
    els.toastMessage.textContent = message;
    els.toast.className = `toast toast--${type}`;
    els.toast.hidden = true;
    void els.toast.offsetWidth;
    els.toast.hidden = false;
    state.toastTimer = window.setTimeout(hideToast, type === 'error' ? 6000 : 4200);
  }

  function hideToast() {
    window.clearTimeout(state.toastTimer);
    els.toast.hidden = true;
  }

  function showHint(message, iconName) {
    els.hintIcon.replaceChildren(createIcon(iconName));
    els.hintText.textContent = message;
    els.hint.hidden = false;
  }

  function hideHint() {
    els.hint.hidden = true;
  }

  function updateFieldPickButtons() {
    Object.keys(fields).forEach((name) => {
      const field = fields[name];
      if (!field) return;
      const active = state.mode === `pick-${name}`;
      field.pickBtn.classList.toggle('is-active', active);
      field.pickBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function clearMode() {
    const hadMode = Boolean(state.mode);
    state.mode = null;
    els.map.classList.remove('is-dropping-pin', 'is-picking-point');
    els.pinBtn.classList.remove('is-active');
    els.pinBtn.setAttribute('aria-pressed', 'false');
    els.pinBtn.setAttribute('aria-label', 'Drop a pin on the map');
    hideHint();
    updateFieldPickButtons();
    return hadMode;
  }

  function setMode(mode) {
    if (state.mode === mode) {
      clearMode();
      return;
    }

    clearMode();
    if (!mode) return;

    map.closePopup();
    hideTopResults();
    Object.values(fields).forEach((field) => {
      if (field) hideFieldResults(field.name);
    });

    state.mode = mode;
    const picking = mode === 'pick-origin' || mode === 'pick-destination';
    els.map.classList.toggle('is-dropping-pin', mode === 'pin');
    els.map.classList.toggle('is-picking-point', picking);
    els.pinBtn.classList.toggle('is-active', mode === 'pin');
    els.pinBtn.setAttribute('aria-pressed', mode === 'pin' ? 'true' : 'false');
    els.pinBtn.setAttribute('aria-label', mode === 'pin' ? 'Cancel dropping a pin' : 'Drop a pin on the map');
    updateFieldPickButtons();

    if (mode === 'pin') {
      showHint('Click the map to drop a pin.', 'pin');
    } else if (mode === 'pick-origin') {
      showHint('Click the map to pick the start.', 'crosshair');
    } else {
      showHint('Click the map to pick the destination.', 'crosshair');
    }
  }

  /* ------------------------------------------------------------------------
     Geocoding (Nominatim) — explicit searches only, throttled to 1 req/sec
     ------------------------------------------------------------------------ */

  const geocodeCache = new Map();
  let geocodeQueue = Promise.resolve();
  let lastGeocodeAt = 0;

  function abortableDelay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = window.setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        window.clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function parseCoordinates(query) {
    const match = String(query)
      .trim()
      .match(/^([+-]?\d{1,2}(?:\.\d+)?)\s*[, ]\s*([+-]?\d{1,3}(?:\.\d+)?)$/);
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return {
      name: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
      display_name: 'Coordinates',
      lat: String(lat),
      lon: String(lng),
      class: 'coordinates',
      type: 'coordinates',
      boundingbox: null
    };
  }

  function geocode(query, signal) {
    const cleaned = String(query).trim().replace(/\s+/g, ' ').slice(0, 160);
    const coordinates = parseCoordinates(cleaned);
    if (coordinates) return Promise.resolve([coordinates]);

    const key = cleaned.toLowerCase();
    if (geocodeCache.has(key)) return Promise.resolve(geocodeCache.get(key));

    const task = async () => {
      const wait = Math.max(0, CONFIG.geocodeMinIntervalMs - (Date.now() - lastGeocodeAt));
      if (wait > 0) await abortableDelay(wait, signal);
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');

      lastGeocodeAt = Date.now();
      let response;
      try {
        const url = `${CONFIG.nominatimUrl}?format=jsonv2&addressdetails=1&limit=6&accept-language=en&q=${encodeURIComponent(cleaned)}`;
        response = await fetch(url, {
          signal,
          headers: { Accept: 'application/json' }
        });
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        const networkError = new Error('Geocoder network failure');
        networkError.userMessage = 'Search is unavailable right now. Check your internet connection and try again.';
        throw networkError;
      }

      if (!response.ok) {
        const httpError = new Error(`Geocoder HTTP ${response.status}`);
        httpError.userMessage =
          response.status === 429
            ? 'Too many searches were sent at once. Wait a moment and try again.'
            : 'Search is temporarily unavailable. Please try again in a moment.';
        throw httpError;
      }

      let data;
      try {
        data = await response.json();
      } catch (error) {
        const parseError = new Error('Invalid geocoder response');
        parseError.userMessage = 'The search service returned an unexpected response. Please try again.';
        throw parseError;
      }

      if (!Array.isArray(data)) {
        const formatError = new Error('Unexpected geocoder response');
        formatError.userMessage = 'The search service returned an unexpected response. Please try again.';
        throw formatError;
      }

      const results = data
        .filter((item) => item && Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lon)))
        .slice(0, 6);

      geocodeCache.set(key, results);
      if (geocodeCache.size > 40) {
        const oldestKey = geocodeCache.keys().next().value;
        geocodeCache.delete(oldestKey);
      }
      return results;
    };

    const pending = geocodeQueue.then(task, task);
    geocodeQueue = pending.catch(() => {});
    return pending;
  }

  /* ------------------------------------------------------------------------
     Place normalisation helpers
     ------------------------------------------------------------------------ */

  const TYPE_LABELS = Object.freeze({
    city: 'City', town: 'Town', village: 'Village', hamlet: 'Village', municipality: 'Municipality',
    suburb: 'Suburb', neighbourhood: 'Neighbourhood', quarter: 'Neighbourhood', city_block: 'Area',
    residential: 'Street', road: 'Street', pedestrian: 'Street', footway: 'Path', path: 'Path',
    cycleway: 'Path', service: 'Road', track: 'Path', primary: 'Road', secondary: 'Road',
    tertiary: 'Road', trunk: 'Road', motorway: 'Road', living_street: 'Street', steps: 'Steps',
    house: 'Address', house_number: 'Address', building: 'Building', address: 'Address',
    amenity: 'Place', shop: 'Shop', tourism: 'Landmark', attraction: 'Attraction', viewpoint: 'Viewpoint',
    restaurant: 'Restaurant', cafe: 'Cafe', fast_food: 'Restaurant', bar: 'Bar', pub: 'Pub',
    school: 'School', college: 'College', university: 'University', hospital: 'Hospital',
    clinic: 'Clinic', pharmacy: 'Pharmacy', bank: 'Bank', atm: 'ATM', hotel: 'Hotel',
    park: 'Park', garden: 'Garden', playground: 'Playground', stadium: 'Stadium', sports_centre: 'Sports centre',
    natural: 'Nature', peak: 'Peak', water: 'Water', bay: 'Bay', beach: 'Beach', island: 'Island',
    forest: 'Forest', wood: 'Wood', railway: 'Railway', station: 'Station', bus_station: 'Bus station',
    aerodrome: 'Airport', airport: 'Airport', terminal: 'Terminal', ferry_terminal: 'Ferry terminal',
    county: 'County', state: 'Region', region: 'Region', country: 'Country', state_district: 'District',
    administrative: 'Area', boundary: 'Area', postcode: 'Postcode', yes: 'Place', coordinates: 'Coordinates',
    commercial: 'Area', industrial: 'Area', retail: 'Area', historic: 'Historic site', monument: 'Monument',
    memorial: 'Memorial', museum: 'Museum', place_of_worship: 'Place of worship', church: 'Church',
    mosque: 'Mosque', synagogue: 'Synagogue', temple: 'Temple', government: 'Government office',
    police: 'Police station', fire_station: 'Fire station', post_office: 'Post office', library: 'Library',
    cinema: 'Cinema', theatre: 'Theatre', marketplace: 'Market', water_park: 'Water park', zoo: 'Zoo',
    theme_park: 'Theme park', camp_site: 'Campsite', campsite: 'Campsite', picnic_site: 'Picnic site',
    bus_stop: 'Bus stop', tram_stop: 'Tram stop', subway_entrance: 'Station entrance'
  });

  function titleCase(value) {
    return String(value)
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (character) => character.toUpperCase());
  }

  function placeTypeLabel(result) {
    const type = safeText(result && result.type);
    const rawClass = safeText(result && result.class) || safeText(result && result.category);
    const addressType = safeText(result && result.addresstype);
    const genericType = !type || type === 'yes' || type === 'administrative' || type === 'boundary';
    if (genericType && addressType && TYPE_LABELS[addressType]) return TYPE_LABELS[addressType];
    if (type && TYPE_LABELS[type]) return TYPE_LABELS[type];
    if (rawClass && TYPE_LABELS[rawClass] && genericType) return TYPE_LABELS[rawClass];
    if (type) return titleCase(type);
    if (addressType) return titleCase(addressType);
    if (rawClass) return titleCase(rawClass);
    return 'Place';
  }

  function resultTitle(result) {
    const name = safeText(result && result.name);
    if (name) return name;
    if (result && result.class === 'coordinates') {
      return `${Number(result.lat).toFixed(6)}, ${Number(result.lon).toFixed(6)}`;
    }
    const firstSegment = safeText(result && result.display_name).split(',').map((part) => part.trim()).filter(Boolean)[0];
    return firstSegment || 'Selected place';
  }

  function shortAddress(result, title) {
    const full = safeText(result && result.display_name);
    if (!full) return '';
    const parts = full.split(',').map((part) => part.trim()).filter(Boolean);
    if (!parts.length) return '';
    const start = parts[0].toLowerCase() === String(title).toLowerCase() ? 1 : 0;
    return parts.slice(start, start + 4).join(', ');
  }

  function pointFromResult(result) {
    const lat = Number(result.lat);
    const lng = Number(result.lon);
    const label = resultTitle(result);
    const isCoordinates = result.class === 'coordinates';
    return {
      lat,
      lng,
      label,
      address: isCoordinates ? '' : shortAddress(result, label),
      typeLabel: placeTypeLabel(result),
      rawClass: safeText(result.class) || safeText(result.category),
      rawType: safeText(result.type),
      addressType: safeText(result.addresstype),
      boundingbox: Array.isArray(result.boundingbox) ? result.boundingbox : null,
      source: 'search'
    };
  }

  function pointFromLatLng(latlng, options = {}) {
    const label = options.label || coordinateText(latlng);
    return {
      lat: latlng.lat,
      lng: latlng.lng,
      label,
      address: options.address || '',
      typeLabel: options.typeLabel || 'Map point',
      rawClass: 'coordinates',
      rawType: 'coordinates',
      addressType: '',
      boundingbox: null,
      source: options.source || 'map'
    };
  }

  /* ------------------------------------------------------------------------
     Custom marker icons + popup content
     ------------------------------------------------------------------------ */

  function createPinMarkerIcon(kind) {
    const isSearch = kind === 'search';
    const color = isSearch ? COLORS.search : COLORS.pin;
    const glyph = isSearch
      ? `<circle cx="19.2" cy="17.9" r="2.4" fill="none" stroke="${color}" stroke-width="1.8"/><path d="m21 19.7 2.2 2.2" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>`
      : `<circle cx="20" cy="18.6" r="2.7" fill="${color}"/>`;
    const html =
      `<div class="map-pin-marker" style="--marker-color:${color}">` +
      `<svg viewBox="0 0 40 50" aria-hidden="true">` +
      `<path d="M20 2C10.6 2 3 9.4 3 18.6 3 31 20 48 20 48s17-17 17-29.4C37 9.4 29.4 2 20 2Z" fill="${color}"/>` +
      `<circle cx="20" cy="18.6" r="6.4" fill="#ffffff"/>${glyph}</svg></div>`;
    return L.divIcon({
      className: 'waypoint-div-icon',
      html,
      iconSize: [40, 50],
      iconAnchor: [20, 48],
      popupAnchor: [0, -44]
    });
  }

  function createRouteMarkerIcon(letter, color) {
    return L.divIcon({
      className: 'waypoint-div-icon',
      html: `<div class="route-badge-marker" style="--marker-color:${color}"><span>${escapeHtml(letter)}</span></div>`,
      iconSize: [34, 42],
      iconAnchor: [17, 41],
      popupAnchor: [0, -36]
    });
  }

  function createUserMarkerIcon() {
    const pinShape =
      'M32 80.5C29.6 77.2 10 53.7 10 31.8 10 18.9 19.8 9 32 9s22 9.9 22 22.8c0 21.9-19.6 45.4-22 48.7Z';
    return L.divIcon({
      className: 'waypoint-div-icon user-location-icon',
      html:
        '<div class="user-location-marker">' +
        '<span class="user-location-pulse" aria-hidden="true"></span>' +
        '<span class="user-location-pulse user-location-pulse--late" aria-hidden="true"></span>' +
        '<span class="user-location-pin-group" aria-hidden="true">' +
        '<svg class="user-location-pin" viewBox="0 0 64 84" focusable="false">' +
        `<path d="${pinShape}" fill="url(#passengerPinFill)" stroke="#ffffff" stroke-width="3.2" stroke-linejoin="round"/>` +
        `<path d="${pinShape}" fill="url(#passengerPinGlow)"/>` +
        '<circle cx="32" cy="31.8" r="17.6" fill="#ffffff"/>' +
        '<circle cx="32" cy="31.8" r="17.6" fill="none" stroke="#dbe8ff" stroke-width="1"/>' +
        '</svg>' +
        '<img class="user-location-person" src="assets/icons/passenger-location.png" alt="" width="216" height="488" draggable="false">' +
        '<span class="marker-heading" aria-hidden="true">' +
        '<svg class="marker-heading-arrow" viewBox="0 0 12 12" focusable="false">' +
        '<path d="M6 0.8 11.2 10.6 6 8.6 0.8 10.6Z"/>' +
        '</svg>' +
        '</span>' +
        '</span>' +
        '<span class="user-location-anchor" aria-hidden="true"></span>' +
        '</div>',
      iconSize: [64, 88],
      iconAnchor: [32, 82],
      popupAnchor: [0, -82]
    });
  }

  function mapTopChromeBottom() {
    let bottom = 0;
    ['.top-dock', '#basemap-switch'].forEach((selector) => {
      const chrome = document.querySelector(selector);
      if (!chrome) return;
      const style = window.getComputedStyle(chrome);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const rect = chrome.getBoundingClientRect();
      if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
    });
    return bottom;
  }

  function popupOptions() {
    // Keep popups clear of the top dock and the basemap switch (including the
    // extra safe-area inset used on phones).
    const topPadding = Math.max(92, Math.ceil(mapTopChromeBottom() + 12));
    return {
      className: 'waypoint-popup',
      maxWidth: 300,
      minWidth: 242,
      autoPanPaddingTopLeft: L.point(18, topPadding),
      autoPanPaddingBottomRight: L.point(18, 62),
      closeButton: true,
      closeOnEscapeKey: true
    };
  }

  function attachPopup(marker, content) {
    marker.bindPopup(L.popup(popupOptions()).setContent(content));
  }

  function buildCoordBlock(latlng) {
    const parts = coordinateParts(latlng);
    const block = el('div', 'coord-block');
    block.setAttribute('aria-label', 'Coordinates');
    const latItem = el('div', 'coord-item');
    latItem.append(el('span', 'coord-label', 'Latitude'), el('span', 'coord-value', parts.lat));
    const lngItem = el('div', 'coord-item');
    lngItem.append(el('span', 'coord-label', 'Longitude'), el('span', 'coord-value', parts.lng));
    block.append(latItem, lngItem);
    return block;
  }

  function buildPopupButton(action) {
    const button = el('button', `popup-btn popup-btn--${action.variant || 'secondary'}`);
    button.type = 'button';
    if (action.iconName) button.appendChild(createIcon(action.iconName));
    if (action.label) button.appendChild(document.createTextNode(action.label));
    if (!action.label || action.ariaLabel) {
      button.setAttribute('aria-label', action.ariaLabel || action.label);
    }
    if (action.title || (!action.label && action.ariaLabel)) {
      button.title = action.title || action.ariaLabel;
    }
    if (action.onClick) button.addEventListener('click', action.onClick);
    return button;
  }

  function buildPopupContent(options) {
    const card = el('div', 'popup-card');
    const head = el('div', 'popup-head');
    const eyebrow = el('span', `popup-eyebrow${options.tone === 'rose' ? ' popup-eyebrow--rose' : ''}`);
    if (options.eyebrowIcon) eyebrow.appendChild(createIcon(options.eyebrowIcon));
    eyebrow.appendChild(document.createTextNode(options.eyebrow || 'Location'));
    head.append(eyebrow, el('h3', 'popup-title', options.title || 'Selected location'));
    card.appendChild(head);

    if (options.description) {
      card.appendChild(el('p', 'popup-description', options.description));
    }

    card.appendChild(buildCoordBlock(options.latlng));

    if (options.actions && options.actions.length) {
      const row = el('div', 'popup-actions');
      options.actions.forEach((action) => row.appendChild(buildPopupButton(action)));
      card.appendChild(row);
    }

    if (options.footerActions && options.footerActions.length) {
      const footer = el('div', 'popup-footer');
      options.footerActions.forEach((action) => footer.appendChild(buildPopupButton(action)));
      card.appendChild(footer);
    }

    return card;
  }

  function buildSearchPopup(point) {
    const latlng = L.latLng(point.lat, point.lng);
    return buildPopupContent({
      eyebrow: point.typeLabel || 'Search result',
      eyebrowIcon: 'search',
      title: point.label,
      description: point.address || '',
      latlng,
      actions: [
        {
          label: 'Directions',
          iconName: 'directions',
          variant: 'primary',
          onClick: () => {
            map.closePopup();
            openDirections({ destination: point });
          }
        },
        {
          iconName: 'copy',
          variant: 'secondary icon',
          ariaLabel: 'Copy coordinates',
          title: 'Copy coordinates',
          onClick: () => copyCoordinates(latlng)
        }
      ]
    });
  }

  function buildPinPopup(point, pinId) {
    const latlng = L.latLng(point.lat, point.lng);
    return buildPopupContent({
      eyebrow: 'Dropped pin',
      eyebrowIcon: 'pin',
      tone: 'rose',
      title: 'Dropped pin',
      description: 'A custom point you placed on the map.',
      latlng,
      actions: [
        {
          label: 'Directions',
          iconName: 'directions',
          variant: 'primary',
          onClick: () => {
            map.closePopup();
            openDirections({ destination: point });
          }
        },
        {
          label: 'Start here',
          iconName: 'navigation',
          variant: 'secondary',
          onClick: () => {
            map.closePopup();
            openDirections({ origin: point });
          }
        }
      ],
      footerActions: [
        {
          label: 'Copy',
          iconName: 'copy',
          variant: 'ghost',
          ariaLabel: 'Copy coordinates',
          title: 'Copy coordinates',
          onClick: () => copyCoordinates(latlng)
        },
        {
          label: 'Remove pin',
          iconName: 'trash',
          variant: 'ghost danger',
          onClick: () => {
            map.closePopup();
            removePin(pinId);
          }
        }
      ]
    });
  }

  function createUserPopup(latlng, accuracy) {
    let current = { latlng, accuracy };
    const currentPoint = () =>
      pointFromLatLng(current.latlng, {
        label: coordinateText(current.latlng),
        typeLabel: 'Current location',
        source: 'location'
      });
    const card = buildPopupContent({
      eyebrow: 'Your location',
      eyebrowIcon: 'locate',
      title: 'You are here',
      description: `${formatAccuracy(accuracy)}. Live GPS from your browser, updated automatically.`,
      latlng,
      actions: [
        {
          label: 'Directions',
          iconName: 'directions',
          variant: 'primary',
          ariaLabel: 'Directions from here',
          title: 'Directions from here',
          onClick: () => {
            map.closePopup();
            openDirections({ origin: currentPoint() });
          }
        },
        {
          iconName: 'copy',
          variant: 'secondary icon',
          ariaLabel: 'Copy coordinates',
          title: 'Copy coordinates',
          onClick: () => copyCoordinates(current.latlng)
        }
      ]
    });
    const description = card.querySelector('.popup-description');
    const coordValues = card.querySelectorAll('.coord-value');

    // Update text in place so an open popup is never torn down while the
    // passenger is reading it or tapping its buttons as GPS fixes stream in.
    function update(nextLatlng, nextAccuracy) {
      current = { latlng: nextLatlng, accuracy: nextAccuracy };
      if (description) {
        description.textContent = `${formatAccuracy(nextAccuracy)}. Live GPS from your browser, updated automatically.`;
      }
      if (coordValues.length >= 2) {
        coordValues[0].textContent = nextLatlng.lat.toFixed(6);
        coordValues[1].textContent = nextLatlng.lng.toFixed(6);
      }
    }

    return { card, update };
  }

  /* ------------------------------------------------------------------------
     Dropped pins
     ------------------------------------------------------------------------ */

  function dropPin(latlng) {
    const point = pointFromLatLng(latlng, {
      label: coordinateText(latlng),
      typeLabel: 'Dropped pin',
      source: 'pin'
    });
    const pinId = ++state.pinCounter;
    const marker = L.marker(latlng, {
      icon: createPinMarkerIcon('pin'),
      title: 'Dropped pin',
      alt: 'Dropped pin',
      zIndexOffset: 450,
      keyboard: true
    });
    attachPopup(marker, buildPinPopup(point, pinId));
    layers.pins.addLayer(marker);
    state.pins.set(pinId, marker);
    marker.openPopup();
  }

  function removePin(pinId) {
    const marker = state.pins.get(pinId);
    if (!marker) return;
    layers.pins.removeLayer(marker);
    state.pins.delete(pinId);
  }

  function onMapClick(event) {
    hideTopResults();
    Object.values(fields).forEach((field) => {
      if (field) hideFieldResults(field.name);
    });

    if (state.mode === 'pin') {
      dropPin(event.latlng);
      clearMode();
      return;
    }

    if (state.mode === 'pick-origin' || state.mode === 'pick-destination') {
      const fieldName = state.mode === 'pick-origin' ? 'origin' : 'destination';
      const point = pointFromLatLng(event.latlng, {
        label: coordinateText(event.latlng),
        typeLabel: fieldName === 'origin' ? 'Map starting point' : 'Map destination',
        source: 'map-pick'
      });
      setFieldPoint(fieldName, point);
      clearMode();
    }
  }

  /* ------------------------------------------------------------------------
     Current location (browser Geolocation API)
     ------------------------------------------------------------------------ */

  function setLocatingUI(loading) {
    state.locating = loading;
    els.locateBtn.classList.toggle('is-loading', loading);
    els.locateBtn.setAttribute('aria-busy', loading ? 'true' : 'false');
    const hasLocation = els.locateBtn.classList.contains('has-location');
    els.locateBtn.setAttribute(
      'aria-label',
      loading ? 'Finding your location' : hasLocation ? 'Center on my current location' : 'Show my current location'
    );
  }

  function isDriverSession() {
    return document.body.dataset.role === 'driver';
  }

  /* ------------------------------------------------------------------------
     GPS stabilization: swallow stationary jitter, follow real movement
     ------------------------------------------------------------------------ */

  // Phones keep producing fixes while stationary, each one a few meters off in
  // a random direction. Rendering every fix makes pins dance in place and
  // distances flicker. The stabilizer freezes the reported position inside an
  // accuracy-proportional deadband and only follows the device once movement is
  // confirmed — either by the next fix agreeing with it (an outlier never
  // confirms) or by a decaying offset tracker proving the displacement is
  // sustained rather than scattered jitter. While frozen, the pin settles a
  // few decimeters at a time toward a sustained offset, so a short relocation
  // is picked up silently without ever dancing.
  const GPS_TUNING = Object.freeze({
    maxAccuracy: 65,       // m — fixes coarser than this never move the pin
    deadbandMin: 12,       // m — shifts smaller than this are always jitter
    deadbandMax: 35,       // m — cap so weak GPS cannot hide real movement
    deadbandFactor: 1.8,   // deadband ≈ 180% of the reported accuracy radius
    emaAlpha: 0.15,        // weight of each fix in the sustained-offset tracker
    sustainedMeters: 5,    // m — tracker offset that proves real relocation
    settleRate: 0.15,      // fraction of a sustained offset closed per fix
    settleMinMeters: 0.3,  // m — below this the pin does not move at all
    settlePublishMeters: 8, // m — settled distance treated as real movement
    minMovingDeadband: 5,  // m — deadband floor while the device is moving fast
    betterMargin: 8        // m — recenter immediately on a much better fix
  });

  function createGpsStabilizer() {
    const fixed = {
      has: false,
      lat: 0,
      lng: 0,
      accuracy: Infinity,
      emaX: 0,
      emaY: 0,
      settleTotal: 0,
      pending: null
    };

    function reset() {
      fixed.has = false;
      fixed.accuracy = Infinity;
      fixed.emaX = 0;
      fixed.emaY = 0;
      fixed.settleTotal = 0;
      fixed.pending = null;
    }

    function set(lat, lng, accuracy) {
      fixed.has = true;
      fixed.lat = lat;
      fixed.lng = lng;
      fixed.accuracy = accuracy;
      fixed.emaX = 0;
      fixed.emaY = 0;
      fixed.settleTotal = 0;
      fixed.pending = null;
    }

    function frozen(accepted) {
      return {
        accepted: accepted !== false,
        moved: false,
        lat: fixed.lat,
        lng: fixed.lng,
        accuracy: fixed.accuracy
      };
    }

    return {
      reset,
      // Returns { accepted, moved, lat, lng, accuracy }: lat/lng are the
      // stabilized coordinates to display/publish, `moved` is false while the
      // device is judged stationary. `speed` (m/s, optional) tightens the
      // deadband while the device is clearly moving so vehicles are followed
      // almost in real time.
      accept(lat, lng, accuracy, speed) {
        const quality = Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 25;
        // The first fix always becomes the anchor (even on coarse sources such
        // as laptop WiFi positioning) so the pin still appears.
        if (!fixed.has) {
          set(lat, lng, quality);
          return { accepted: true, moved: true, lat, lng, accuracy: quality };
        }
        if (quality > GPS_TUNING.maxAccuracy) {
          // Too coarse to trust: keep the previous stabilized position.
          return frozen(false);
        }
        const metersPerLng = 111320 * Math.cos((fixed.lat * Math.PI) / 180);
        const dx = (lng - fixed.lng) * metersPerLng;
        const dy = (lat - fixed.lat) * 111320;
        const dist = Math.hypot(dx, dy);
        const moving = Number.isFinite(speed) && speed > 0 ? speed : 0;
        const deadband = Math.max(
          GPS_TUNING.minMovingDeadband,
          Math.min(
            GPS_TUNING.deadbandMax,
            Math.max(GPS_TUNING.deadbandMin, quality * GPS_TUNING.deadbandFactor)
          ) / (1 + moving / 8)
        );
        // Decaying offset tracker: jitter points in random directions and
        // cancels out, while a sustained displacement accumulates.
        fixed.emaX = fixed.emaX * (1 - GPS_TUNING.emaAlpha) + dx * GPS_TUNING.emaAlpha;
        fixed.emaY = fixed.emaY * (1 - GPS_TUNING.emaAlpha) + dy * GPS_TUNING.emaAlpha;
        const muchBetter = fixed.accuracy - quality >= GPS_TUNING.betterMargin;

        if (dist > deadband) {
          if (muchBetter) {
            set(lat, lng, quality);
            return { accepted: true, moved: true, lat, lng, accuracy: quality };
          }
          // Confirm before following: real movement is either echoed by the
          // next fix landing near it, or keeps progressing away from the pin.
          // An outlier does neither — the next fix returns toward the pin.
          if (fixed.pending) {
            const confirmDist = Math.hypot(
              (lng - fixed.pending.lng) * metersPerLng,
              (lat - fixed.pending.lat) * 111320
            );
            if (confirmDist <= fixed.pending.deadband || dist > fixed.pending.distFromPin) {
              set(lat, lng, quality);
              return { accepted: true, moved: true, lat, lng, accuracy: quality };
            }
            fixed.pending = { lat, lng, deadband, distFromPin: dist };
            return frozen();
          }
          fixed.pending = { lat, lng, deadband, distFromPin: dist };
          return frozen();
        }

        // Back inside the deadband: the pending jump was jitter, drop it.
        fixed.pending = null;

        // Stationary jitter unless the offset tracker says the displacement is
        // sustained (short real relocation or slow drift).
        const sustained = Math.hypot(fixed.emaX, fixed.emaY) >= GPS_TUNING.sustainedMeters;
        if (muchBetter) {
          set(lat, lng, quality);
          return { accepted: true, moved: true, lat, lng, accuracy: quality };
        }
        if (sustained) {
          const settledLat = fixed.lat + (lat - fixed.lat) * GPS_TUNING.settleRate;
          const settledLng = fixed.lng + (lng - fixed.lng) * GPS_TUNING.settleRate;
          const settledDist = Math.hypot(
            (settledLng - fixed.lng) * metersPerLng,
            (settledLat - fixed.lat) * 111320
          );
          if (settledDist >= GPS_TUNING.settleMinMeters) {
            fixed.lat = settledLat;
            fixed.lng = settledLng;
            fixed.settleTotal += settledDist;
          }
          if (fixed.settleTotal >= GPS_TUNING.settlePublishMeters) {
            // The device has quietly relocated: surface it as movement.
            fixed.settleTotal = 0;
            fixed.pending = null;
            return { accepted: true, moved: true, lat: fixed.lat, lng: fixed.lng, accuracy: quality };
          }
        }
        return frozen();
      }
    };
  }

  const passengerStabilizer = createGpsStabilizer();

  // Movement + direction tracker ------------------------------------------------
  // Feeds the direction arrow inside a marker (passenger, live bus, driver):
  // combines GPS speed/heading with the bearing between successive fixes so the
  // arrow appears only while its owner is really moving — a valid device heading
  // wins, otherwise the displacement bearing is used. The arrow lingers briefly
  // between fixes and hides once movement stops.
  const HEADING_TUNING = Object.freeze({
    minSpeed: 0.6,        // m/s (~2.2 km/h) — reported speed that means "moving"
    stopSpeed: 0.3,       // m/s — reported speed below which movement is over
    minMoveMeters: 1.2,   // m — displacement needed to derive a fix-to-fix bearing
    lingerMs: 4500,       // ms — keep the arrow between noisy/slow fixes
    maxGapMs: 120000      // ms — never derive a bearing across a stale gap
  });

  function headingBearing(a, b) {
    const lat1 = (a.lat * Math.PI) / 180;
    const lat2 = (b.lat * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180) / Math.PI;
  }

  function headingDistance(a, b) {
    const radius = 6371000;
    const lat1 = (a.lat * Math.PI) / 180;
    const lat2 = (b.lat * Math.PI) / 180;
    const dLat = lat2 - lat1;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function createHeadingTracker() {
    let moving = false;
    let heading = null;
    let anchor = null;
    let lastMoveAt = 0;

    function reset() {
      moving = false;
      heading = null;
      anchor = null;
      lastMoveAt = 0;
    }

    function snapshot() {
      return { moving: moving && heading !== null, heading };
    }

    return {
      reset,
      // sample: { lat, lng, heading? (deg), speed? (m/s), allowDerived?, time? }
      update(sample) {
        const lat = Number(sample && sample.lat);
        const lng = Number(sample && sample.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          return snapshot();
        }
        const rawTime = Number(sample.time);
        const now = Number.isFinite(rawTime) && rawTime > 0 ? rawTime : Date.now();
        const pos = { lat, lng };
        const speed = sample.speed === null || sample.speed === undefined ? null : Number(sample.speed);
        const hasSpeed = speed !== null && Number.isFinite(speed) && speed >= 0;
        const rawHeading = sample.heading === null || sample.heading === undefined ? null : Number(sample.heading);
        const hasHeading = rawHeading !== null && Number.isFinite(rawHeading) && rawHeading >= 0 && rawHeading < 360;

        let derivedBearing = null;
        if (sample.allowDerived !== false) {
          if (!anchor) {
            anchor = { lat, lng, t: now };
          } else {
            const gap = now - anchor.t;
            if (gap > HEADING_TUNING.maxGapMs || gap < 0) {
              anchor = { lat, lng, t: now };
            } else if (headingDistance(anchor, pos) >= HEADING_TUNING.minMoveMeters) {
              derivedBearing = ((headingBearing(anchor, pos) % 360) + 360) % 360;
              anchor = { lat, lng, t: now };
            }
          }
        } else if (hasSpeed && speed < HEADING_TUNING.stopSpeed) {
          // Clearly parked: reset the bearing anchor for the next departure.
          anchor = { lat, lng, t: now };
        }

        let nextMoving;
        if (hasSpeed && speed >= HEADING_TUNING.minSpeed) {
          nextMoving = true;
          lastMoveAt = now;
        } else if (hasSpeed && speed < HEADING_TUNING.stopSpeed) {
          // A reported stop is trusted over raw position noise.
          nextMoving = false;
        } else if (derivedBearing !== null) {
          nextMoving = true;
          lastMoveAt = now;
        } else {
          nextMoving = moving && now - lastMoveAt <= HEADING_TUNING.lingerMs;
        }

        if (nextMoving) {
          if (hasHeading) heading = rawHeading;
          else if (derivedBearing !== null) heading = derivedBearing;
        }
        moving = nextMoving;
        return snapshot();
      }
    };
  }

  const passengerHeading = createHeadingTracker();

  // Geolocation fields are nullable: Number(null) would silently turn a missing
  // speed/heading into 0 (which reads as "parked" / "due north"), so guard them.
  function optionalNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function parsePosition(position) {
    const coords = (position && position.coords) || {};
    const lat = Number(coords.latitude);
    const lng = Number(coords.longitude);
    const accuracy = optionalNumber(coords.accuracy);
    const speed = optionalNumber(coords.speed);
    const heading = optionalNumber(coords.heading);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return {
      latlng: L.latLng(lat, lng),
      accuracy: accuracy !== null && accuracy >= 0 ? accuracy : null,
      speed: speed !== null && speed >= 0 ? speed : null,
      heading: heading !== null && heading >= 0 && heading < 360 ? heading : null
    };
  }

  // Feed the passenger's direction arrow from a fresh GPS fix. `realMove` says
  // the stabilizer confirmed the position change (so displacement can be trusted
  // even when the device does not report speed/heading).
  function syncPassengerHeading(latlng, fix, realMove, time) {
    if (!state.userMarker) return;
    const result = passengerHeading.update({
      lat: latlng.lat,
      lng: latlng.lng,
      heading: fix.heading,
      speed: fix.speed,
      allowDerived: fix.speed !== null || realMove === true,
      time
    });
    setMarkerDirection(state.userMarker, result.heading, result.moving);
  }

  function stopUserLocationWatch() {
    passengerStabilizer.reset();
    passengerHeading.reset();
    if (state.locationWatchId === null) return;
    try {
      navigator.geolocation.clearWatch(state.locationWatchId);
    } catch (error) {
      // ignore clearWatch errors
    }
    state.locationWatchId = null;
  }

  function startUserLocationWatch() {
    if (state.locationWatchId !== null || isDriverSession()) return;
    if (!('geolocation' in navigator) || !window.isSecureContext) return;
    try {
      state.locationWatchId = navigator.geolocation.watchPosition(
        handleLiveLocationUpdate,
        handleLiveLocationError,
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
      );
    } catch (error) {
      state.locationWatchId = null;
    }
  }

  function updatePassengerMarker(latlng, accuracy) {
    if (isDriverSession()) {
      passengerHeading.reset();
      if (state.userMarker) {
        map.removeLayer(state.userMarker);
        state.userMarker = null;
      }
      if (state.userAccuracy) {
        layers.accuracy.removeLayer(state.userAccuracy);
        state.userAccuracy = null;
      }
      state.userAccuracyValue = null;
      state.userPopupUpdate = null;
      return;
    }

    state.userAccuracyValue = Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null;

    if (!state.userMarker) {
      passengerHeading.reset();
      state.userMarker = L.marker(latlng, {
        icon: createUserMarkerIcon(),
        title: 'Your current location',
        alt: 'Your current location',
        zIndexOffset: 1000,
        keyboard: true,
        riseOnHover: true
      }).addTo(map);
      const markerEl = state.userMarker.getElement();
      if (markerEl) markerEl.setAttribute('aria-label', 'Your current location');
    } else {
      state.userMarker.setLatLng(latlng);
      // Keep an open popup anchored to the marker as live fixes arrive.
      if (state.userMarker.isPopupOpen()) {
        const openPopup = state.userMarker.getPopup();
        if (openPopup) openPopup.setLatLng(latlng);
      }
    }

    if (state.userAccuracyValue !== null && state.userAccuracyValue > 0) {
      if (!state.userAccuracy) {
        state.userAccuracy = L.circle(latlng, {
          radius: state.userAccuracyValue,
          color: '#2563eb',
          weight: 1.5,
          opacity: 0.55,
          fillColor: '#3b82f6',
          fillOpacity: 0.1,
          className: 'user-accuracy-ring',
          interactive: false
        }).addTo(layers.accuracy);
      } else {
        state.userAccuracy.setLatLng(latlng).setRadius(state.userAccuracyValue);
      }
    } else if (state.userAccuracy) {
      layers.accuracy.removeLayer(state.userAccuracy);
      state.userAccuracy = null;
    }

    if (!state.userMarker.getTooltip()) {
      state.userMarker.bindTooltip(
        '<span class="user-location-label-dot" aria-hidden="true"></span><span>YOU ARE HERE</span>',
        {
          permanent: true,
          direction: 'top',
          offset: [0, -80],
          className: 'user-location-tooltip',
          opacity: 1
        }
      );
    }

    if (state.userPopupUpdate) {
      state.userPopupUpdate(latlng, accuracy);
    } else {
      const popup = createUserPopup(latlng, accuracy);
      state.userPopupUpdate = popup.update;
      attachPopup(state.userMarker, popup.card);
    }

    els.locateBtn.classList.add('has-location');
    els.locateBtn.dataset.tooltip = 'Center on me';
    els.locateBtn.title = 'Center on my current location';
    els.locateBtn.setAttribute('aria-label', 'Center on my current location');
  }

  function followUserLocation(latlng) {
    if (!state.followUserLocation || state.mode) return;
    if (document.body.classList.contains('directions-open')) return;
    // Let an explicit Center on Me fly-to finish before live watch fixes
    // resume following, otherwise a fix arriving mid-flight would cancel the
    // recenter/zoom animation and pan at the old zoom.
    if (performance.now() < (state.followSuspendedUntil || 0)) return;
    const targetZoom = map.getZoom();
    const target = locationViewTarget(latlng, targetZoom);
    if (map.getCenter().distanceTo(target) < 0.5) return;
    map.panTo(target, { animate: !prefersReducedMotion, duration: 0.45 });
  }

  function handleLiveLocationUpdate(position) {
    if (isDriverSession()) {
      stopUserLocationWatch();
      return;
    }
    const fix = parsePosition(position);
    if (!fix) return;
    state.locationWatchErrorShown = false;
    if (state.locating) {
      // A fresh live fix can satisfy an in-flight Center on Me request even when
      // getCurrentPosition is slow to answer. Claim the request so its pending
      // callback is ignored, and run the normal success/center flow once.
      state.locateToken += 1;
      handleLocationSuccess(position, { auto: state.locateAuto, focus: state.locateFocus });
      return;
    }
    // Stabilize first: the pin stays frozen while the device is stationary and
    // listeners (bus distances) receive the same settled position.
    const stabilized = passengerStabilizer.accept(fix.latlng.lat, fix.latlng.lng, fix.accuracy, fix.speed);
    const displayLatLng = L.latLng(stabilized.lat, stabilized.lng);
    const now = Date.now();
    state.lastLocationAt = now;
    // The marker/ring refresh every fix, but the pin itself only moves when the
    // stabilizer reports real movement (or settles after a small relocation).
    updatePassengerMarker(displayLatLng, fix.accuracy);
    // Direction arrow tracks the raw fixes (not the frozen pin) so it can follow
    // slow movement even while the stabilizer holds the pin still. Coarse fixes
    // the stabilizer rejected never change the arrow.
    if (stabilized.accepted) syncPassengerHeading(fix.latlng, fix, stabilized.moved, now);
    const displaced = state.userLatLng ? state.userLatLng.distanceTo(displayLatLng) : Infinity;
    if (stabilized.moved || !state.userLatLng || displaced >= 5) {
      state.userLatLng = displayLatLng;
      notifyUserLocation(displayLatLng, fix.accuracy, { heading: fix.heading, speed: fix.speed });
    }
    followUserLocation(state.userLatLng);
  }

  function handleLiveLocationError(error) {
    if (isDriverSession()) return;
    const code = error && typeof error.code === 'number' ? error.code : -1;
    if (code !== 1) return; // Timeouts/unavailability: watchPosition keeps trying.
    stopUserLocationWatch();
    // Permission was revoked mid-session: drop the stale live marker and stop following.
    if (state.userMarker) {
      map.removeLayer(state.userMarker);
      state.userMarker = null;
    }
    if (state.userAccuracy) {
      layers.accuracy.removeLayer(state.userAccuracy);
      state.userAccuracy = null;
    }
    state.userAccuracyValue = null;
    state.userPopupUpdate = null;
    state.userLatLng = null;
    state.lastLocationAt = 0;
    state.followUserLocation = false;
    // Abandon any in-flight locate request so its late callback cannot revive
    // the marker after permission was revoked.
    state.locateToken += 1;
    state.pendingLocateManual = false;
    els.locateBtn.classList.remove('has-location');
    els.locateBtn.dataset.tooltip = 'Center on me';
    els.locateBtn.title = 'Show my current location';
    setLocatingUI(false);
    notifyUserLocationError(error);
    if (!state.locationWatchErrorShown) {
      state.locationWatchErrorShown = true;
      showToast('Location access was lost. Live location has stopped.', 'error');
    }
  }

  function locateUser(options) {
    const auto = Boolean(options && options.auto === true);
    const focus = !(options && options.focus === false);
    if (state.locating) {
      if (!auto) state.pendingLocateManual = true;
      return;
    }

    if (!('geolocation' in navigator)) {
      notifyUserLocationError({ code: -1, message: 'This browser does not support location detection.' });
      if (!auto) showToast('This browser does not support location detection.', 'error');
      return;
    }

    if (!window.isSecureContext) {
      notifyUserLocationError({ code: -1, message: 'Location needs a secure connection (HTTPS).' });
      if (!auto) showToast('Location needs a secure connection. Open this page over HTTPS or localhost and try again.', 'error');
      return;
    }

    state.locateToken += 1;
    state.locateAuto = auto;
    state.locateFocus = focus;
    const token = state.locateToken;
    setLocatingUI(true);
    try {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (token !== state.locateToken) return;
          handleLocationSuccess(position, { auto, focus });
        },
        (error) => {
          if (token !== state.locateToken) return;
          handleLocationError(error, { auto });
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 0
        }
      );
    } catch (error) {
      if (token !== state.locateToken) return;
      setLocatingUI(false);
      notifyUserLocationError({ code: -1, message: 'Your location could not be requested.' });
      if (!auto) showToast('Your location could not be requested. Please try again.', 'error');
    }
  }

  function locationViewTarget(latlng, zoom) {
    // On phones the account panel is a bottom sheet. Center the passenger pin in
    // the map area that stays visible between the top controls and the sheet.
    const trackingPanel = document.getElementById('tracking-panel');
    if (
      window.matchMedia('(max-width: 760px)').matches &&
      trackingPanel &&
      trackingPanel.classList.contains('is-open')
    ) {
      const panelTop = trackingPanel.getBoundingClientRect().top;
      if (panelTop > 0) {
        const visibleTop = mapTopChromeBottom() + 12;
        const mapHeight = map.getSize().y;
        const visibleCenter = visibleTop + Math.max(0, panelTop - visibleTop) / 2;
        const shift = mapHeight / 2 - visibleCenter;
        if (shift > 0) {
          return map.unproject(map.project(latlng, zoom).add([0, shift]), zoom);
        }
      }
    }
    return latlng;
  }

  function focusUserLocation(latlng, animate) {
    leaveInitialOverview();
    const targetZoom = Math.max(map.getZoom(), CONFIG.userLocationZoom);
    const targetCenter = locationViewTarget(latlng, targetZoom);
    const shouldAnimate = Boolean(animate) && !prefersReducedMotion;
    // Give live-location follows a short quiet window while the camera moves.
    state.followSuspendedUntil = performance.now() + (shouldAnimate ? 1050 : 120);
    if (!shouldAnimate) {
      map.setView(targetCenter, targetZoom);
    } else {
      map.flyTo(targetCenter, targetZoom, { duration: 0.85 });
    }
    updateZoomDistanceLabel();
  }

  // Role changes swap between the old blurred Tangub City backdrop on the guest
  // landing and the fitted Philippines overview for signed-in passengers and
  // drivers. A signed-in user who has already moved the map keeps their view.
  function syncRoleView(role) {
    const nextRole = role || document.body.dataset.role || 'guest';
    if (nextRole === 'guest') {
      if (cameraAvailable() && camera.active) resetMapCameraHard();
      viewState.initialOverview = true;
      applyLandingBackdropView();
      updateZoomDistanceLabel();
      return;
    }
    if (viewState.initialOverview) applyInitialView();
    updateZoomDistanceLabel();
  }

  function autoLocateUser(options) {
    const force = Boolean(options && options.force === true);
    const focus = !(options && options.focus === false);
    // A request is already in flight; its success handler will place the
    // marker. A focus request made while it runs (for example, the user opens
    // the account panel manually) is honored when that fix arrives.
    if (state.locating) {
      if (focus) state.pendingLocateManual = true;
      return;
    }
    const now = Date.now();
    const recent = !force && Boolean(
      state.userLatLng &&
      state.lastLocationAt &&
      now - state.lastLocationAt < 1500
    );
    if (recent) {
      if (!focus) return;
      // The panel may have just opened (or finished sliding in): bring the
      // fresh position into the visible map area without a redundant GPS call.
      state.followUserLocation = !isDriverSession();
      focusUserLocation(state.userLatLng, true);
      return;
    }
    // Always request a fresh real-time fix (including after login and whenever
    // the account panel is opened), never just re-use a cached position.
    locateUser({ auto: true, focus });
  }

  function notifyUserLocation(latlng, accuracy, options) {
    const opts = options || {};
    const detail = {
      lat: latlng.lat,
      lng: latlng.lng,
      accuracy: Number.isFinite(accuracy) ? accuracy : null,
      heading: Number.isFinite(opts.heading) ? opts.heading : null,
      speedMs: Number.isFinite(opts.speed) ? opts.speed : null
    };
    state.locationListeners.slice().forEach((listener) => {
      try {
        listener(detail);
      } catch (error) {
        // A listener failure must never break the map's own locate flow.
      }
    });
  }

  function notifyUserLocationError(error) {
    const code = error && typeof error.code === 'number' ? error.code : -1;
    const detail = {
      code,
      message: (error && error.message) || ''
    };
    state.locationErrorListeners.slice().forEach((listener) => {
      try {
        listener(detail);
      } catch (error) {
        // A listener failure must never break the map's own locate flow.
      }
    });
  }

  function handleLocationSuccess(position, options) {
    const auto = Boolean(options && options.auto === true);
    const pendingManual = state.pendingLocateManual;
    state.pendingLocateManual = false;
    setLocatingUI(false);
    const fix = parsePosition(position);
    if (!fix) {
      if (!auto || pendingManual) showToast('Your browser returned an invalid location. Please try again.', 'error');
      return;
    }

    const { latlng, accuracy, speed, heading } = fix;
    state.userLatLng = latlng;
    state.lastLocationAt = Date.now();
    state.locationWatchErrorShown = false;
    state.focusToken += 1;
    map.closePopup();

    // Drivers use the live bus / OFF TRAVEL marker as their map presence. Never
    // add the blue passenger-style "YOU ARE HERE" marker or accuracy ring for them.
    if (isDriverSession()) {
      stopUserLocationWatch();
      updatePassengerMarker(latlng, accuracy);
    } else {
      // Anchor the stabilizer to this fresh fix so the next watch update cannot
      // snap the pin back to an older cached position.
      passengerStabilizer.reset();
      passengerStabilizer.accept(latlng.lat, latlng.lng, accuracy, speed);
      updatePassengerMarker(latlng, accuracy);
      syncPassengerHeading(latlng, fix, true, Date.now());
      startUserLocationWatch();
    }

    // Boot / deep-link auto-location only places the marker and feeds distance
    // listeners; it must not steal the Philippines overview. An explicit locate
    // click (including one queued while an auto request was in flight) focuses.
    const shouldFocus = pendingManual || !(options && options.focus === false);
    state.followUserLocation = !isDriverSession() && shouldFocus;
    if (shouldFocus) focusUserLocation(latlng, true);
    notifyUserLocation(latlng, accuracy, { heading, speed });

    if (Number.isFinite(accuracy) && accuracy > 200) {
      const readable = accuracy >= 1000 ? `${(accuracy / 1000).toFixed(1)} km` : `${Math.round(accuracy)} m`;
      showToast(`Location found, but accuracy is low (about ±${readable}). Move to an open area for a better fix.`, 'info');
    } else if (!auto || pendingManual) {
      showToast('Centered on your current location.', 'success');
    }
  }

  function handleLocationError(error, options) {
    const auto = Boolean(options && options.auto === true);
    const pendingManual = state.pendingLocateManual;
    state.pendingLocateManual = false;
    setLocatingUI(false);
    const code = error && typeof error.code === 'number' ? error.code : -1;
    let message = 'Your location could not be determined right now. Please try again.';
    if (code === 1) {
      message = 'Location access was denied. Allow location access for this site in your browser settings, then try again.';
    } else if (code === 2) {
      message = 'Your location could not be determined. Check that location services are turned on and try again.';
    } else if (code === 3) {
      message = 'The location request timed out. Please try again.';
    }
    notifyUserLocationError({ code, message });
    if (auto && !pendingManual) {
      const info =
        code === 1
          ? 'Allow location access for this site to center the map on you. Tap the locate button anytime to try again.'
          : 'Your location could not be determined right now. Tap the locate button to try again.';
      showToast(info, 'info');
      return;
    }
    showToast(message, 'error');
  }

  /* ------------------------------------------------------------------------
     Search UI — shared results + top search bar
     ------------------------------------------------------------------------ */

  function renderSearchMessage(container, options) {
    const type = options.type || 'empty';
    container.replaceChildren();
    container.hidden = false;
    const wrap = el('div', `search-message search-message--${type}`);
    const iconWrap = el('span', 'message-icon');
    iconWrap.appendChild(type === 'loading' ? createSpinner() : createIcon(type === 'error' ? 'alert' : 'search'));
    const body = el('div', 'message-body');
    body.append(el('strong', '', options.title), el('p', '', options.text));
    if (options.onRetry) {
      const retry = el('button', 'message-retry', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', options.onRetry);
      body.appendChild(retry);
    }
    wrap.append(iconWrap, body);
    container.appendChild(wrap);
  }

  function createResultItem(point, onSelect) {
    const button = el('button', 'result-item');
    button.type = 'button';
    button.setAttribute('role', 'option');
    const iconWrap = el('span', 'result-icon');
    iconWrap.appendChild(createIcon(point.rawClass === 'coordinates' ? 'crosshair' : 'pin'));
    const body = el('span', 'result-body');
    body.append(
      el('span', 'result-name', point.label),
      el('span', 'result-address', point.address || point.typeLabel || 'Coordinates')
    );
    button.append(iconWrap, body, el('span', 'result-type', point.typeLabel || 'Place'));
    button.addEventListener('click', () => onSelect(point));
    return button;
  }

  function setTopSearchLoading(loading) {
    els.searchSubmit.classList.toggle('is-loading', loading);
    els.searchSubmit.setAttribute('aria-busy', loading ? 'true' : 'false');
  }

  function updateSearchClear() {
    els.searchClear.hidden = els.searchInput.value.length === 0;
  }

  function hideTopResults() {
    if (state.topController) {
      state.topController.abort();
      state.topController = null;
    }
    setTopSearchLoading(false);
    els.searchResults.hidden = true;
    els.searchResults.replaceChildren();
    els.searchInput.setAttribute('aria-expanded', 'false');
    els.searchInput.removeAttribute('aria-busy');
  }

  function showTopMessage(options) {
    els.searchResults.hidden = false;
    els.searchInput.setAttribute('aria-expanded', 'true');
    renderSearchMessage(els.searchResults, options);
  }

  function renderTopResults(points) {
    els.searchResults.replaceChildren();
    els.searchResults.hidden = false;
    els.searchInput.setAttribute('aria-expanded', 'true');

    const head = el('div', 'results-head');
    head.append(
      el('span', '', 'Search results'),
      el('span', 'results-count', `${points.length} ${points.length === 1 ? 'place' : 'places'}`)
    );
    const list = el('div', 'results-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Search results');
    points.forEach((point) => list.appendChild(createResultItem(point, () => selectTopResult(point))));
    els.searchResults.append(head, list);
  }

  async function runTopSearch() {
    const query = els.searchInput.value.trim();

    if (state.topController) {
      state.topController.abort();
      state.topController = null;
    }

    if (!query) {
      setTopSearchLoading(false);
      showTopMessage({
        type: 'empty',
        title: 'Enter a place to search',
        text: 'Type a city, street, landmark, or address, then press Enter.'
      });
      els.searchInput.focus();
      return;
    }

    if (query.length < 2 && !parseCoordinates(query)) {
      setTopSearchLoading(false);
      showTopMessage({
        type: 'empty',
        title: 'Keep typing',
        text: 'Enter at least two characters, or paste latitude and longitude.'
      });
      els.searchInput.focus();
      return;
    }

    const controller = new AbortController();
    state.topController = controller;
    setTopSearchLoading(true);
    els.searchInput.setAttribute('aria-busy', 'true');
    els.searchInput.setAttribute('aria-expanded', 'true');
    els.searchResults.hidden = false;
    renderSearchMessage(els.searchResults, {
      type: 'loading',
      title: 'Searching the map…',
      text: 'Looking for places that match your search.'
    });

    try {
      const rawResults = await geocode(query, controller.signal);
      if (controller.signal.aborted || state.topController !== controller) return;

      const points = rawResults
        .map(pointFromResult)
        .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));

      state.topResults = points;
      if (!points.length) {
        const shownQuery = query.length > 56 ? `${query.slice(0, 56)}…` : query;
        renderSearchMessage(els.searchResults, {
          type: 'empty',
          title: 'No places found',
          text: `We couldn't find a match for “${shownQuery}”. Check the spelling or try a more specific place or address.`
        });
        return;
      }

      renderTopResults(points);
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (state.topController !== controller) return;
      renderSearchMessage(els.searchResults, {
        type: 'error',
        title: 'Search failed',
        text: (error && error.userMessage) || 'Search is unavailable right now. Please try again.',
        onRetry: runTopSearch
      });
    } finally {
      if (state.topController === controller) {
        state.topController = null;
        setTopSearchLoading(false);
        els.searchInput.removeAttribute('aria-busy');
      }
    }
  }

  function selectTopResult(point) {
    hideTopResults();
    els.searchInput.value = point.label;
    updateSearchClear();
    els.searchInput.blur();

    if (state.directionsOpen) closeDirections();
    clearMode();
    showSearchResultOnMap(point);
  }

  function getAreaView(point) {
    if (!point.boundingbox || (point.rawClass !== 'place' && point.rawClass !== 'boundary')) return null;
    const values = point.boundingbox.map(Number);
    if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return null;
    const [south, north, west, east] = values;
    if (south > north || west > east) return null;
    const bounds = L.latLngBounds([south, west], [north, east]);
    if (!bounds.isValid()) return null;
    const maxZoomByType = {
      country: 6,
      state: 9,
      region: 9,
      county: 11,
      city: 13,
      town: 14,
      village: 15,
      municipality: 13,
      administrative: 13
    };
    const typeKey = point.addressType || point.rawType;
    const maxZoom = maxZoomByType[typeKey] || (point.rawClass === 'boundary' ? 11 : 14);
    return { bounds, maxZoom };
  }

  function zoomForPoint(point) {
    if (point.rawClass === 'coordinates') {
      return Math.min(Math.max(map.getZoom(), 15), 17);
    }
    const zoomByType = {
      house: 18, building: 18, house_number: 18, address: 18,
      road: 17, residential: 17, pedestrian: 17, footway: 17, path: 17,
      neighbourhood: 16, quarter: 16, suburb: 15,
      village: 14, town: 13, city: 12, municipality: 12,
      county: 11, state: 9, region: 9, country: 6,
      administrative: 12, boundary: 11
    };
    const typeKey = point.addressType || point.rawType;
    if (zoomByType[typeKey]) return zoomByType[typeKey];
    if (zoomByType[point.rawType]) return zoomByType[point.rawType];
    if (point.rawClass === 'highway') return 17;
    if (point.rawClass === 'place') return 14;
    return 17;
  }

  function focusMapOnPoint(point, marker) {
    leaveInitialOverview();
    state.followUserLocation = false;
    const token = ++state.focusToken;
    let fallbackTimer = null;

    const openPopup = () => {
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      if (token !== state.focusToken || state.searchMarker !== marker) return;
      if (!map.hasLayer(marker)) return;
      marker.openPopup();
    };

    const finish = () => {
      map.off('moveend', finish);
      openPopup();
    };

    const area = getAreaView(point);
    if (area) {
      if (prefersReducedMotion) {
        map.fitBounds(area.bounds, {
          paddingTopLeft: L.point(36, 98),
          paddingBottomRight: L.point(48, 54),
          maxZoom: area.maxZoom,
          animate: false
        });
        openPopup();
        return;
      }
      map.fitBounds(area.bounds, {
        paddingTopLeft: L.point(36, 98),
        paddingBottomRight: L.point(48, 54),
        maxZoom: area.maxZoom,
        animate: true,
        duration: 0.65
      });
      map.once('moveend', finish);
      fallbackTimer = window.setTimeout(openPopup, 950);
      return;
    }

    const targetZoom = zoomForPoint(point);
    const target = L.latLng(point.lat, point.lng);
    if (prefersReducedMotion) {
      map.setView(target, targetZoom);
      openPopup();
      return;
    }
    if (map.getCenter().distanceTo(target) < 1 && map.getZoom() === targetZoom) {
      openPopup();
      return;
    }
    map.flyTo(target, targetZoom, { duration: 0.85 });
    map.once('moveend', finish);
    fallbackTimer = window.setTimeout(openPopup, 1300);
  }

  function showSearchResultOnMap(point) {
    if (state.searchMarker) layers.search.removeLayer(state.searchMarker);
    const marker = L.marker([point.lat, point.lng], {
      icon: createPinMarkerIcon('search'),
      title: point.label,
      alt: point.label,
      zIndexOffset: 600,
      keyboard: true
    });
    attachPopup(marker, buildSearchPopup(point));
    layers.search.addLayer(marker);
    state.searchMarker = marker;
    focusMapOnPoint(point, marker);
  }

  /* ------------------------------------------------------------------------
     Directions panel — fields + open/close
     ------------------------------------------------------------------------ */

  const routeMarkers = {
    origin: null,
    destination: null
  };

  function createFieldController(name) {
    const group = els.panel.querySelector(`.field-group[data-field="${name}"]`);
    return {
      name,
      group,
      shell: group.querySelector('.field-shell'),
      input: name === 'origin' ? els.originInput : els.destinationInput,
      results: name === 'origin' ? els.originResults : els.destinationResults,
      searchBtn: group.querySelector('[data-action="search"]'),
      pickBtn: group.querySelector('[data-action="pick"]'),
      controller: null,
      loading: false,
      lastQuery: ''
    };
  }

  fields.origin = createFieldController('origin');
  fields.destination = createFieldController('destination');

  function setFieldLoading(name, loading) {
    const field = fields[name];
    field.loading = loading;
    field.searchBtn.classList.toggle('is-loading', loading);
    field.input.setAttribute('aria-busy', loading ? 'true' : 'false');
  }

  function hideFieldResults(name) {
    const field = fields[name];
    if (!field) return;
    if (field.controller) {
      field.controller.abort();
      field.controller = null;
    }
    setFieldLoading(name, false);
    field.results.hidden = true;
    field.results.replaceChildren();
    field.input.setAttribute('aria-expanded', 'false');
    field.input.removeAttribute('aria-busy');
  }

  function showFieldMessage(name, options) {
    const field = fields[name];
    field.results.hidden = false;
    field.input.setAttribute('aria-expanded', 'true');
    renderSearchMessage(field.results, options);
  }

  function renderFieldResults(name, points) {
    const field = fields[name];
    field.results.replaceChildren();
    field.results.hidden = false;
    field.input.setAttribute('aria-expanded', 'true');
    points.forEach((point) => field.results.appendChild(createResultItem(point, () => selectFieldResult(name, point))));
  }

  async function runFieldSearch(name) {
    const field = fields[name];
    const query = field.input.value.trim();

    if (field.controller) {
      field.controller.abort();
      field.controller = null;
    }

    if (!query) {
      setFieldLoading(name, false);
      showFieldMessage(name, {
        type: 'empty',
        title: 'Enter a location',
        text: 'Type a place, address, or latitude,longitude first.'
      });
      field.input.focus();
      return;
    }

    if (query.length < 2 && !parseCoordinates(query)) {
      setFieldLoading(name, false);
      showFieldMessage(name, {
        type: 'empty',
        title: 'Keep typing',
        text: 'Enter at least two characters, or paste latitude and longitude.'
      });
      field.input.focus();
      return;
    }

    const currentPoint = state.route[name];
    if (currentPoint && query === currentPoint.label) {
      field.input.focus();
      return;
    }

    const controller = new AbortController();
    field.controller = controller;
    field.lastQuery = query;
    setFieldLoading(name, true);
    showFieldMessage(name, {
      type: 'loading',
      title: 'Searching…',
      text: `Looking for “${query.length > 44 ? `${query.slice(0, 44)}…` : query}”.`
    });

    try {
      const rawResults = await geocode(query, controller.signal);
      if (controller.signal.aborted || field.controller !== controller) return;

      const points = rawResults
        .map(pointFromResult)
        .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));

      if (!points.length) {
        showFieldMessage(name, {
          type: 'empty',
          title: 'No places found',
          text: 'Try a more specific name, a nearby landmark, or an address with a city.'
        });
        return;
      }

      renderFieldResults(name, points);
    } catch (error) {
      if ((error && error.name === 'AbortError') || field.controller !== controller) return;
      showFieldMessage(name, {
        type: 'error',
        title: 'Search failed',
        text: (error && error.userMessage) || 'Search is unavailable right now. Please try again.',
        onRetry: () => runFieldSearch(name)
      });
    } finally {
      if (field.controller === controller) {
        field.controller = null;
        setFieldLoading(name, false);
        field.input.removeAttribute('aria-busy');
      }
    }
  }

  function selectFieldResult(name, point) {
    const field = fields[name];
    hideFieldResults(name);
    field.input.blur();
    setFieldPoint(name, point);
  }

  function setFieldPoint(name, point) {
    const field = fields[name];
    hideFieldResults(name);
    state.route[name] = point ? { ...point } : null;
    field.input.value = point ? point.label : '';
    field.input.title = point && point.address ? point.address : '';
    field.shell.classList.toggle('is-resolved', Boolean(point));
    field.input.setAttribute('aria-invalid', 'false');
    onRoutePointsChanged();
  }

  function handleFieldInput(name) {
    const field = fields[name];
    const currentPoint = state.route[name];
    hideFieldResults(name);

    if (currentPoint && field.input.value.trim() !== currentPoint.label) {
      state.route[name] = null;
      field.input.title = '';
      field.shell.classList.remove('is-resolved');
      onRoutePointsChanged();
    }
  }

  function handleFieldKeydown(name, event) {
    const field = fields[name];

    if (event.key === 'Enter') {
      event.preventDefault();
      const firstResult = field.results.querySelector('.result-item');
      const query = field.input.value.trim();
      if (!field.results.hidden && firstResult && !field.loading && query === field.lastQuery) {
        firstResult.click();
      } else {
        runFieldSearch(name);
      }
      return;
    }

    if (event.key === 'Escape' && !field.results.hidden) {
      event.stopPropagation();
      hideFieldResults(name);
      return;
    }

    if (event.key === 'ArrowDown' && !field.results.hidden) {
      const firstResult = field.results.querySelector('.result-item');
      if (firstResult) {
        event.preventDefault();
        firstResult.focus();
      }
    }
  }

  function syncRouteFieldsFromState() {
    ['origin', 'destination'].forEach((name) => {
      const field = fields[name];
      const point = state.route[name];
      hideFieldResults(name);
      field.input.value = point ? point.label : '';
      field.input.title = point && point.address ? point.address : '';
      field.shell.classList.toggle('is-resolved', Boolean(point));
      field.input.setAttribute('aria-invalid', 'false');
    });
    els.swapBtn.disabled = !state.route.origin && !state.route.destination;
  }

  function updateMobilePanelOffset() {
    const isMobile = window.matchMedia('(max-width: 760px)').matches;
    const trackingPanel = document.getElementById('tracking-panel');
    let openPanel = null;
    if (state.directionsOpen) openPanel = els.panel;
    else if (trackingPanel && trackingPanel.classList.contains('is-open')) openPanel = trackingPanel;
    const offset = isMobile && openPanel
      ? Math.ceil(openPanel.getBoundingClientRect().height + 10)
      : 0;
    document.documentElement.style.setProperty('--mobile-panel-offset', `${offset}px`);
  }

  function setDirectionsOpen(open) {
    state.directionsOpen = open;
    els.panel.classList.toggle('is-open', open);
    els.panel.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (open) {
      els.panel.removeAttribute('inert');
    } else {
      els.panel.setAttribute('inert', '');
    }
    document.body.classList.toggle('directions-open', open);
    els.directionsToggle.classList.toggle('is-active', open);
    els.directionsToggle.setAttribute('aria-pressed', open ? 'true' : 'false');
    els.directionsToggle.setAttribute('aria-label', open ? 'Close directions' : 'Open directions');
    els.directionsToggle.title = open ? 'Close directions' : 'Directions';
    updateMobilePanelOffset();
  }

  function openDirections(initial = {}) {
    state.followUserLocation = false;
    hideTopResults();
    clearMode();
    // Only one side panel is shown at a time; the live-bus panel steps aside.
    if (window.WaypointTracking && typeof window.WaypointTracking.closePanel === 'function') {
      window.WaypointTracking.closePanel();
    }

    state.route.origin = initial.origin ? { ...initial.origin } : null;
    state.route.destination = initial.destination ? { ...initial.destination } : null;
    state.route.data = null;
    state.route.status = 'idle';
    cancelRouteRequest();
    clearRouteLine();
    syncRouteFieldsFromState();
    updateEndpointMarker('origin');
    updateEndpointMarker('destination');

    setDirectionsOpen(true);
    onRoutePointsChanged();

    const targetName = !state.route.origin ? 'origin' : !state.route.destination ? 'destination' : null;
    if (targetName) {
      window.setTimeout(() => {
        if (state.directionsOpen) {
          fields[targetName].input.focus({ preventScroll: true });
        }
      }, prefersReducedMotion ? 0 : 240);
    }
  }

  function resetRouteState() {
    state.route.origin = null;
    state.route.destination = null;
    state.route.data = null;
    state.route.status = 'idle';
    cancelRouteRequest();
    clearRouteLine();
    removeRouteMarkers();
    syncRouteFieldsFromState();
    renderRouteState();
  }

  function closeDirections() {
    if (!state.directionsOpen) return;
    if (state.mode === 'pick-origin' || state.mode === 'pick-destination') clearMode();
    setDirectionsOpen(false);
    resetRouteState();
  }

  function toggleDirections() {
    if (state.directionsOpen) {
      closeDirections();
    } else {
      openDirections();
    }
  }

  /* ------------------------------------------------------------------------
     Route calculation (OSRM) + summary
     ------------------------------------------------------------------------ */

  function iconMarkup(name, className = '') {
    return `<svg class="icon${className ? ` ${className}` : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function updateEndpointMarker(name) {
    const point = state.route[name];
    if (!point) {
      if (routeMarkers[name]) {
        layers.endpoints.removeLayer(routeMarkers[name]);
        routeMarkers[name] = null;
      }
      return;
    }

    const latlng = [point.lat, point.lng];
    if (!routeMarkers[name]) {
      const isOrigin = name === 'origin';
      routeMarkers[name] = L.marker(latlng, {
        icon: createRouteMarkerIcon(isOrigin ? 'A' : 'B', isOrigin ? COLORS.origin : COLORS.destination),
        interactive: false,
        keyboard: false,
        zIndexOffset: isOrigin ? 700 : 710
      });
      layers.endpoints.addLayer(routeMarkers[name]);
    } else {
      routeMarkers[name].setLatLng(latlng);
    }
  }

  function removeRouteMarkers() {
    ['origin', 'destination'].forEach((name) => {
      if (routeMarkers[name]) {
        layers.endpoints.removeLayer(routeMarkers[name]);
        routeMarkers[name] = null;
      }
    });
  }

  function clearRouteLine() {
    layers.routeLine.clearLayers();
  }

  function cancelRouteRequest() {
    if (state.route.controller) {
      state.route.controller.abort();
      state.route.controller = null;
    }
    state.route.requestId += 1;
  }

  function onRoutePointsChanged() {
    els.swapBtn.disabled = !state.route.origin && !state.route.destination;
    updateEndpointMarker('origin');
    updateEndpointMarker('destination');

    if (state.route.origin && state.route.destination) {
      calculateRoute();
    } else {
      cancelRouteRequest();
      clearRouteLine();
      state.route.status = 'idle';
      state.route.data = null;
      state.route.error = '';
      renderRouteState();
    }
  }

  function drawRouteLine(latlngs) {
    clearRouteLine();
    const casing = L.polyline(latlngs, {
      color: '#ffffff',
      weight: 9,
      opacity: 0.96,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    });
    const line = L.polyline(latlngs, {
      color: '#2563eb',
      weight: 5.5,
      opacity: 1,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    });
    layers.routeLine.addLayer(casing);
    layers.routeLine.addLayer(line);
  }

  function fitRouteBounds(latlngs, origin, destination) {
    const bounds = L.latLngBounds(latlngs);
    bounds.extend([origin.lat, origin.lng]);
    bounds.extend([destination.lat, destination.lng]);
    if (!bounds.isValid()) return;

    const size = map.getSize();
    const isMobile = window.matchMedia('(max-width: 760px)').matches;
    let topLeft;
    let bottomRight;

    if (isMobile) {
      const panelHeight = els.panel.getBoundingClientRect().height;
      topLeft = L.point(26, 96);
      bottomRight = L.point(26, Math.ceil(panelHeight + 30));
    } else {
      const panelRight = els.panel.getBoundingClientRect().right;
      topLeft = L.point(Math.ceil(panelRight + 34), 96);
      bottomRight = L.point(54, 58);
    }

    bottomRight.y = Math.max(70, Math.min(bottomRight.y, size.y - topLeft.y - 110));
    topLeft.x = Math.min(topLeft.x, Math.max(22, size.x - 190));

    const options = {
      paddingTopLeft: topLeft,
      paddingBottomRight: bottomRight,
      maxZoom: 16
    };

    if (prefersReducedMotion) {
      map.fitBounds(bounds, { ...options, animate: false });
    } else {
      map.fitBounds(bounds, { ...options, animate: true, duration: 0.6 });
    }
  }

  async function calculateRoute() {
    const origin = state.route.origin;
    const destination = state.route.destination;
    if (!origin || !destination) return;

    cancelRouteRequest();
    const requestId = state.route.requestId;
    const controller = new AbortController();
    state.route.controller = controller;
    state.route.status = 'loading';
    state.route.data = null;
    state.route.error = '';
    clearRouteLine();
    renderRouteState();

    const straightDistance = L.latLng(origin.lat, origin.lng).distanceTo(L.latLng(destination.lat, destination.lng));
    if (straightDistance < 8) {
      state.route.controller = null;
      state.route.status = 'error';
      state.route.error = 'Your starting point and destination are basically the same place. Choose a different point.';
      renderRouteState();
      return;
    }

    const coordinates = `${origin.lng.toFixed(6)},${origin.lat.toFixed(6)};${destination.lng.toFixed(6)},${destination.lat.toFixed(6)}`;
    const url = `${CONFIG.osrmUrl}/${coordinates}?overview=full&geometries=geojson&steps=false&alternatives=false`;

    try {
      let response;
      try {
        response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' }
        });
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        throw Object.assign(new Error('Routing network failure'), {
          userMessage: 'Could not reach the routing service. Check your internet connection and try again.'
        });
      }

      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }

      if (!response.ok || !data || data.code !== 'Ok' || !Array.isArray(data.routes) || !data.routes.length) {
        let message = 'No driving route could be found between these two points. Try a different starting point or destination.';
        if (data && data.code === 'NoRoute') {
          message = 'No drivable route connects these two points. Try a different starting point or destination.';
        } else if (response.status === 429) {
          message = 'The routing service is busy right now. Wait a moment and try again.';
        } else if (!data || data.code !== 'NoRoute') {
          message = 'The routing service is temporarily unavailable. Please try again in a moment.';
        }
        throw Object.assign(new Error(`Route request failed (${response.status})`), { userMessage: message });
      }

      const route = data.routes[0];
      const distance = Number(route.distance);
      const duration = Number(route.duration);
      const rawCoordinates = route.geometry && Array.isArray(route.geometry.coordinates) ? route.geometry.coordinates : [];
      const latlngs = rawCoordinates
        .map((pair) => [Number(pair[1]), Number(pair[0])])
        .filter((pair) => Number.isFinite(pair[0]) && Number.isFinite(pair[1]));

      if (!latlngs.length || !Number.isFinite(distance) || !Number.isFinite(duration)) {
        throw Object.assign(new Error('Incomplete route geometry'), {
          userMessage: 'The routing service returned an incomplete route. Please try again.'
        });
      }

      if (requestId !== state.route.requestId || state.route.controller !== controller) return;

      state.route.controller = null;
      state.route.status = 'success';
      state.route.data = { distance, duration, latlngs };
      drawRouteLine(latlngs);
      fitRouteBounds(latlngs, origin, destination);
      renderRouteState();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (requestId !== state.route.requestId || state.route.controller !== controller) return;
      state.route.controller = null;
      state.route.status = 'error';
      state.route.data = null;
      state.route.error = (error && error.userMessage) || 'The route could not be calculated. Please try again.';
      clearRouteLine();
      renderRouteState();
    }
  }

  function renderRouteState() {
    const route = state.route;

    if (route.status === 'loading') {
      els.routeState.innerHTML =
        '<div class="route-card route-card--loading">' +
        '<span class="spinner" aria-hidden="true"></span>' +
        '<div><strong>Finding the best route…</strong><p>Calculating distance and driving time.</p></div>' +
        '</div>';
      return;
    }

    if (route.status === 'error') {
      els.routeState.innerHTML =
        '<div class="route-card route-card--error" role="alert">' +
        `<span class="state-icon state-icon--error">${iconMarkup('alert')}</span>` +
        '<div><strong>Route unavailable</strong>' +
        `<p>${escapeHtml(route.error || 'The route could not be calculated. Please try again.')}</p>` +
        `<button type="button" class="pill-button" data-route-action="retry">${iconMarkup('swap')}Try again</button>` +
        '</div></div>';
      return;
    }

    if (route.status === 'success' && route.data) {
      const duration = formatDuration(route.data.duration);
      const distance = formatDistance(route.data.distance);
      els.routeState.innerHTML =
        '<div class="route-summary">' +
        '<div class="route-summary-top">' +
        `<span class="mode-pill">${iconMarkup('car')}Driving</span>` +
        '<button type="button" class="text-button" data-route-action="clear">Clear route</button>' +
        '</div>' +
        '<div class="route-stats">' +
        `<div class="route-stat"><span class="stat-label">${iconMarkup('clock')}Est. time</span><strong>${escapeHtml(duration)}</strong></div>` +
        `<div class="route-stat"><span class="stat-label">${iconMarkup('route')}Distance</span><strong>${escapeHtml(distance)}</strong></div>` +
        '</div>' +
        '<p class="route-note">Driving estimate from ' +
        '<a href="https://project-osrm.org/" target="_blank" rel="noopener noreferrer">OSRM</a> using OpenStreetMap data. ' +
        'Actual travel time varies with traffic and road conditions.</p>' +
        '</div>';
      return;
    }

    let title = 'Plan your route';
    let text = 'Enter a starting point and destination to calculate distance and driving time.';
    if (route.origin && !route.destination) {
      title = 'Add a destination';
      text = 'Now choose where you want to go to see the driving route.';
    } else if (!route.origin && route.destination) {
      title = 'Add a starting point';
      text = 'Now choose where you want to start to see the driving route.';
    }

    els.routeState.innerHTML =
      `<div class="route-empty">${iconMarkup('route')}` +
      `<div><strong>${title}</strong><p>${text}</p></div></div>`;
  }

  function clearRoutePoints() {
    state.route.origin = null;
    state.route.destination = null;
    state.route.data = null;
    state.route.status = 'idle';
    state.route.error = '';
    cancelRouteRequest();
    clearRouteLine();
    removeRouteMarkers();
    syncRouteFieldsFromState();
    renderRouteState();
    if (state.directionsOpen) fields.origin.input.focus({ preventScroll: true });
  }

  function swapRoutePoints() {
    if (!state.route.origin && !state.route.destination) return;
    const previousOrigin = state.route.origin;
    state.route.origin = state.route.destination;
    state.route.destination = previousOrigin;
    syncRouteFieldsFromState();
    onRoutePointsChanged();
  }

  function handleRouteStateClick(event) {
    const button = event.target.closest('[data-route-action]');
    if (!button) return;
    const action = button.getAttribute('data-route-action');
    if (action === 'retry') calculateRoute();
    else if (action === 'clear') clearRoutePoints();
  }

  /* ------------------------------------------------------------------------
     Result keyboard navigation + event wiring
     ------------------------------------------------------------------------ */

  function handleResultNavigation(event, container, input, onEscape) {
    const items = Array.from(container.querySelectorAll('.result-item'));
    if (!items.length) return;
    const currentIndex = items.indexOf(document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(Math.max(currentIndex, -1) + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (currentIndex <= 0) input.focus();
      else items[currentIndex - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      input.focus();
    }
  }

  function bindEvents() {
    map.on('click', onMapClick);

    // Top search
    els.searchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runTopSearch();
    });

    els.searchInput.addEventListener('input', () => {
      updateSearchClear();
      if (!els.searchResults.hidden) hideTopResults();
    });

    els.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !els.searchResults.hidden) {
        const firstResult = els.searchResults.querySelector('.result-item');
        if (firstResult) {
          event.preventDefault();
          firstResult.focus();
        }
      } else if (event.key === 'Escape' && !els.searchResults.hidden) {
        event.stopPropagation();
        hideTopResults();
      }
    });

    els.searchResults.addEventListener('keydown', (event) => {
      handleResultNavigation(event, els.searchResults, els.searchInput, hideTopResults);
    });

    els.searchClear.addEventListener('click', () => {
      hideTopResults();
      els.searchInput.value = '';
      updateSearchClear();
      els.searchInput.focus();
    });

    // Basemap switcher
    if (els.basemapSatellite) els.basemapSatellite.addEventListener('click', () => setBasemapMode('satellite'));
    if (els.basemapStreet) els.basemapStreet.addEventListener('click', () => setBasemapMode('map'));

    // Floating map controls
    els.directionsToggle.addEventListener('click', toggleDirections);
    els.locateBtn.addEventListener('click', () => locateUser());
    els.pinBtn.addEventListener('click', () => setMode('pin'));
    els.zoomIn.addEventListener('click', () => {
      leaveInitialOverview();
      map.zoomIn();
    });
    els.zoomOut.addEventListener('click', () => {
      leaveInitialOverview();
      map.zoomOut();
    });
    els.hintCancel.addEventListener('click', clearMode);

    // Keep the zoom-distance readout in sync with every zoom/pan path: buttons,
    // wheel, pinch, double-click, keyboard, fit/fly animations and map APIs.
    ['zoom', 'zoomanim', 'zoomend', 'move', 'moveend', 'viewreset', 'resize'].forEach((eventName) => {
      map.on(eventName, updateZoomDistanceLabel);
    });

    // Directions panel
    els.directionsClose.addEventListener('click', closeDirections);
    els.swapBtn.addEventListener('click', swapRoutePoints);
    els.routeState.addEventListener('click', handleRouteStateClick);

    Object.values(fields).forEach((field) => {
      field.input.addEventListener('input', () => handleFieldInput(field.name));
      field.input.addEventListener('keydown', (event) => handleFieldKeydown(field.name, event));
      field.searchBtn.addEventListener('click', () => runFieldSearch(field.name));
      field.pickBtn.addEventListener('click', () => setMode(`pick-${field.name}`));
      field.results.addEventListener('keydown', (event) => {
        handleResultNavigation(event, field.results, field.input, () => hideFieldResults(field.name));
      });
    });

    // Global dismissal behaviour
    els.toastClose.addEventListener('click', hideToast);

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (state.mode) {
        clearMode();
        return;
      }
      if (!els.searchResults.hidden) hideTopResults();
    });

    document.addEventListener('pointerdown', (event) => {
      if (!els.searchWrap.contains(event.target)) hideTopResults();
      Object.values(fields).forEach((field) => {
        if (!field.group.contains(event.target)) hideFieldResults(field.name);
      });
    });

    document.addEventListener('focusin', (event) => {
      if (!els.searchWrap.contains(event.target) && !els.searchResults.hidden) hideTopResults();
      Object.values(fields).forEach((field) => {
        if (!field.group.contains(event.target) && !field.results.hidden) hideFieldResults(field.name);
      });
    });

    // Any direct user gesture on the map (native or camera-driven) ends the
    // initial-overview mode so a later resize does not undo the user's view.
    els.map.addEventListener('wheel', leaveInitialOverview, { passive: true });
    els.map.addEventListener('touchstart', leaveInitialOverview, { passive: true });
    map.on('dragstart', leaveInitialOverview);

    window.addEventListener('resize', () => {
      updateMobilePanelOffset();
      updateZoomDistanceLabel();
      schedulePhilippinesResize();
    });
    if (typeof ResizeObserver === 'function') {
      // Catches layout-driven size changes (mobile browser chrome, panel layout)
      // even when the window resize event itself is delayed or absent.
      new ResizeObserver(() => schedulePhilippinesResize()).observe(els.map);
    }
    if ('ResizeObserver' in window) {
      const panelObserver = new ResizeObserver(updateMobilePanelOffset);
      panelObserver.observe(els.panel);
      const trackingPanel = document.getElementById('tracking-panel');
      if (trackingPanel) panelObserver.observe(trackingPanel);
    }
  }

  function validUserLatLng(latlng) {
    const lat = Number(latlng && latlng.lat);
    const lng = Number(latlng && latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return L.latLng(lat, lng);
  }

  // Small bridge for assets/js/tracking.js (live buses, driver dashboard, account chip).
  window.WaypointMapBridge = {
    map,
    L,
    layers,
    syncRoleView,
    autoLocateUser,
    locateUser,
    onUserLocation(callback) {
      if (typeof callback !== 'function') return () => {};
      state.locationListeners.push(callback);
      if (state.userLatLng) {
        try {
          callback({
            lat: state.userLatLng.lat,
            lng: state.userLatLng.lng,
            accuracy: state.userAccuracyValue
          });
        } catch (error) {
          // ignore listener errors
        }
      }
      return () => {
        state.locationListeners = state.locationListeners.filter((listener) => listener !== callback);
      };
    },
    onUserLocationError(callback) {
      if (typeof callback !== 'function') return () => {};
      state.locationErrorListeners.push(callback);
      return () => {
        state.locationErrorListeners = state.locationErrorListeners.filter((listener) => listener !== callback);
      };
    },
    getUserLocation() {
      return {
        lat: state.userLatLng ? state.userLatLng.lat : null,
        lng: state.userLatLng ? state.userLatLng.lng : null,
        accuracy: state.userAccuracyValue,
        updatedAt: state.lastLocationAt || 0,
        watching: state.locationWatchId !== null,
        following: state.followUserLocation
      };
    },
    stopFollowingUserLocation() {
      state.followUserLocation = false;
    },
    focusUserLocation(latlng, options) {
      const point = validUserLatLng(latlng);
      if (!point) return;
      state.userLatLng = point;
      if (options && typeof options.follow === 'boolean') {
        state.followUserLocation = options.follow && !isDriverSession();
      }
      focusUserLocation(point, !(options && options.animate === false));
    },
    rememberUserLocation(latlng) {
      const point = validUserLatLng(latlng);
      if (point) state.userLatLng = point;
    },
    openDirections,
    closeDirections,
    showToast,
    hideToast,
    formatDistance,
    createGpsStabilizer,
    createHeadingTracker,
    setMarkerDirection,
    clearMode,
    hideTopResults,
    prefersReducedMotion,
    refreshPanelLayout: updateMobilePanelOffset
  };

  function init() {
    bindEvents();
    map.on('dragstart click dblclick', () => {
      state.followUserLocation = false;
      leaveInitialOverview();
    });
    // Any map movement or zoom that did not come from the initial fit (native
    // keyboard, wheel, box zoom, zoom controls, programmatic focus, ...) ends
    // the initial-overview lock so later layout changes keep the user's view.
    map.on('movestart zoomstart', () => {
      if (!viewState.applyingInitial) leaveInitialOverview();
    });
    window.addEventListener('pagehide', stopUserLocationWatch);
    updateSearchClear();
    syncRouteFieldsFromState();
    renderRouteState();
    updateMobilePanelOffset();
    updateZoomDistanceLabel();
    window.requestAnimationFrame(() => {
      map.invalidateSize({ pan: false });
      if (viewState.initialOverview) applyInitialView();
      else enforcePhilippinesViewport();
    });
  }

  init();
})();

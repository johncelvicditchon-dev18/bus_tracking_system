/* ==========================================================================
   Waypoint Maps
   Google Maps JavaScript API — satellite hybrid / street basemap, Google
   geocoding, Google driving directions, live GPS markers and routes.
   ========================================================================== */

(() => {
  'use strict';

  const CONFIG = Object.freeze({
    defaultCenter: [13.58, 121.8], // Philippines overview fallback only — the exact initial framing is fitted on load
    defaultZoom: 5, // Philippines-wide fallback zoom; the initial view is fitted to the viewport
    landingCenter: [8.0611, 123.7517], // Tangub City backdrop shown blurred behind the guest landing card
    landingZoom: 15.75, // city-scale landing backdrop zoom (smaller screens start 0.5 wider)
    userLocationZoom: 17, // street-level view used when centering on the user
    defaultBasemap: 'satellite', // 'satellite' = Google hybrid (imagery + roads/labels), 'map' = Google roadmap
    minZoom: 3,
    maxZoom: 21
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

  if (!window.google || !window.google.maps || typeof window.google.maps.Map !== 'function') {
    if (els.mapLoading) {
      els.mapLoading.textContent = 'Google Maps could not be loaded. Check your connection and API key.';
    }
    return;
  }

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ZOOM_DISTANCE_WIDTH = 110; // px span used to measure the current ground distance
  const TILE_SIZE = 256;
  const MIN_ZOOM = CONFIG.minZoom;
  const MAX_ZOOM = CONFIG.maxZoom;

  const viewState = {
    initialOverview: true, // keep the guest backdrop / refit the Philippines on role/layout changes until the user moves the map
    applyingInitial: false,
    resizeRaf: 0
  };

  const camera = {
    bearing: 0,
    pitch: 0,
    active: false
  };

  /* ------------------------------------------------------------------------
     Geo primitives (WGS84 + Web Mercator, matching Google Maps zoom units)
     ------------------------------------------------------------------------ */

  function clampNumber(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function clampZoom(z) {
    const value = Number(z);
    if (!Number.isFinite(value)) return CONFIG.defaultZoom;
    return clampNumber(value, MIN_ZOOM, MAX_ZOOM);
  }

  function normalizeBearing(value) {
    let b = ((Number(value) || 0) % 360 + 360) % 360;
    if (Math.abs(b - 360) < 0.001 || Math.abs(b) < 0.001) b = 0;
    return b;
  }

  function haversine(a, b) {
    const radius = 6371000;
    const lat1 = (a.lat * Math.PI) / 180;
    const lat2 = (b.lat * Math.PI) / 180;
    const dLat = lat2 - lat1;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  class LatLng {
    constructor(lat, lng) {
      if (lat instanceof LatLng) {
        this.lat = lat.lat;
        this.lng = lat.lng;
        return;
      }
      if (Array.isArray(lat)) {
        this.lat = Number(lat[0]);
        this.lng = Number(lat[1]);
        return;
      }
      if (lat && typeof lat === 'object') {
        if (typeof lat.lat === 'function' && typeof lat.lng === 'function') {
          this.lat = Number(lat.lat());
          this.lng = Number(lat.lng());
          return;
        }
        this.lat = Number(lat.lat);
        this.lng = Number(lat.lng !== undefined ? lat.lng : lat.lon);
        return;
      }
      this.lat = Number(lat);
      this.lng = Number(lng);
    }

    distanceTo(other) {
      return haversine(this, toLatLng(other));
    }

    equals(other) {
      const o = toLatLng(other);
      return this.lat === o.lat && this.lng === o.lng;
    }
  }

  function toLatLng(value) {
    return value instanceof LatLng ? value : new LatLng(value);
  }

  class Point {
    constructor(x, y) {
      if (x instanceof Point) {
        this.x = x.x;
        this.y = x.y;
        return;
      }
      if (Array.isArray(x)) {
        this.x = Number(x[0]);
        this.y = Number(x[1]);
        return;
      }
      if (x && typeof x === 'object') {
        this.x = Number(x.x);
        this.y = Number(x.y);
        return;
      }
      this.x = Number(x);
      this.y = Number(y);
    }

    add(other) {
      const p = toPoint(other);
      return new Point(this.x + p.x, this.y + p.y);
    }

    subtract(other) {
      const p = toPoint(other);
      return new Point(this.x - p.x, this.y - p.y);
    }

    round() {
      return new Point(Math.round(this.x), Math.round(this.y));
    }
  }

  function toPoint(value) {
    return value instanceof Point ? value : new Point(value);
  }

  function projectLatLng(latlng, zoom) {
    const ll = toLatLng(latlng);
    const z = Number.isFinite(Number(zoom)) ? Number(zoom) : 0;
    const scale = TILE_SIZE * Math.pow(2, z);
    const latRad = (clampNumber(ll.lat, -85.05112878, 85.05112878) * Math.PI) / 180;
    const x = ((ll.lng + 180) / 360) * scale;
    const y = (0.5 - Math.log((1 + Math.sin(latRad)) / (1 - Math.sin(latRad))) / (4 * Math.PI)) * scale;
    return new Point(x, y);
  }

  function unprojectPoint(point, zoom) {
    const p = toPoint(point);
    const z = Number.isFinite(Number(zoom)) ? Number(zoom) : 0;
    const scale = TILE_SIZE * Math.pow(2, z);
    const lng = (p.x / scale) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * p.y) / scale;
    const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
    return new LatLng(lat, lng);
  }

  function eachLatLng(value, callback) {
    if (!value) return;
    if (value instanceof LatLng) {
      callback(value);
      return;
    }
    if (Array.isArray(value)) {
      if (
        value.length >= 2 &&
        typeof value[0] === 'number' &&
        typeof value[1] === 'number'
      ) {
        callback(new LatLng(value[0], value[1]));
        return;
      }
      value.forEach((item) => eachLatLng(item, callback));
      return;
    }
    if (value.south !== undefined && value.west !== undefined) {
      callback(new LatLng(value.south, value.west));
      callback(new LatLng(value.north, value.east));
      return;
    }
    const ll = toLatLng(value);
    if (Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) callback(ll);
  }

  class LatLngBounds {
    constructor(a, b) {
      this._south = Infinity;
      this._west = Infinity;
      this._north = -Infinity;
      this._east = -Infinity;
      if (a !== undefined && a !== null) this.extend(a);
      if (b !== undefined && b !== null) this.extend(b);
    }

    extend(value) {
      eachLatLng(value, (ll) => {
        if (!Number.isFinite(ll.lat) || !Number.isFinite(ll.lng)) return;
        this._south = Math.min(this._south, ll.lat);
        this._north = Math.max(this._north, ll.lat);
        this._west = Math.min(this._west, ll.lng);
        this._east = Math.max(this._east, ll.lng);
      });
      return this;
    }

    isValid() {
      return (
        Number.isFinite(this._south) &&
        Number.isFinite(this._north) &&
        Number.isFinite(this._west) &&
        Number.isFinite(this._east) &&
        this._south <= this._north &&
        this._west <= this._east
      );
    }

    getSouthWest() {
      return new LatLng(this._south, this._west);
    }

    getNorthEast() {
      return new LatLng(this._north, this._east);
    }

    getSouth() {
      return this._south;
    }

    getNorth() {
      return this._north;
    }

    getWest() {
      return this._west;
    }

    getEast() {
      return this._east;
    }
  }

  /* ------------------------------------------------------------------------
     Google Map facade
     ------------------------------------------------------------------------ */

  let googleMap = null;

  function toGoogleLatLng(latlng) {
    const ll = toLatLng(latlng);
    return { lat: ll.lat, lng: ll.lng };
  }

  function parseDurationMs(value, fallbackMs) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return fallbackMs;
    return number < 20 ? number * 1000 : number;
  }

  function createMapFacade(container) {
    const listeners = new Map();
    let activePopup = null;
    let activePopupToken = 0;
    let viewAnimationFrame = 0;
    let moveEndFallbackTimer = 0;

    const baseMapOptions = {
      center: { lat: CONFIG.defaultCenter[0], lng: CONFIG.defaultCenter[1] },
      zoom: CONFIG.defaultZoom,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      disableDefaultUI: true,
      clickableIcons: false,
      gestureHandling: 'greedy',
      zoomControl: false,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      backgroundColor: '#e7ecf1',
      heading: 0,
      tilt: 0,
      tiltInteractionEnabled: true,
      headingInteractionEnabled: true
    };
    // Request the WebGL vector renderer so heading/tilt and smooth fractional
    // zoom stay available without requiring a Cloud-configured map ID. Google
    // falls back to raster automatically if WebGL is unavailable.
    if (window.google.maps.RenderingType && window.google.maps.RenderingType.VECTOR) {
      baseMapOptions.renderingType = window.google.maps.RenderingType.VECTOR;
    }
    googleMap = new window.google.maps.Map(container, {
      ...baseMapOptions,
      mapTypeId: window.google.maps.MapTypeId.HYBRID
    });

    const api = {
      _googleMap: googleMap,
      options: { zoomSnap: 0.25, zoomDelta: 1 },

      on(events, handler) {
        if (typeof handler !== 'function') return api;
        String(events)
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .forEach((eventName) => {
            if (!listeners.has(eventName)) listeners.set(eventName, []);
            listeners.get(eventName).push(handler);
          });
        return api;
      },

      off(events, handler) {
        if (typeof handler !== 'function') return api;
        String(events)
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .forEach((eventName) => {
            const list = listeners.get(eventName);
            if (!list) return;
            listeners.set(
              eventName,
              list.filter((entry) => entry !== handler && entry._wmOriginal !== handler)
            );
          });
        return api;
      },

      once(events, handler) {
        if (typeof handler !== 'function') return api;
        const wrapper = (payload) => {
          api.off(events, wrapper);
          handler(payload);
        };
        wrapper._wmOriginal = handler;
        return api.on(events, wrapper);
      },

      getSize() {
        return new Point(
          Math.max(0, container.clientWidth || 0),
          Math.max(0, container.clientHeight || 0)
        );
      },

      getMinZoom() {
        return MIN_ZOOM;
      },

      getMaxZoom() {
        return MAX_ZOOM;
      },

      getZoom() {
        const value = Number(googleMap.getZoom());
        return Number.isFinite(value) ? value : CONFIG.defaultZoom;
      },

      getCenter() {
        const center = googleMap.getCenter();
        if (center && typeof center.lat === 'function') return new LatLng(center.lat(), center.lng());
        return new LatLng(CONFIG.defaultCenter);
      },

      project(latlng, zoom) {
        const z = Number.isFinite(Number(zoom)) ? Number(zoom) : api.getZoom();
        return projectLatLng(latlng, z);
      },

      unproject(point, zoom) {
        const z = Number.isFinite(Number(zoom)) ? Number(zoom) : api.getZoom();
        return unprojectPoint(point, z);
      },

      latLngToContainerPoint(latlng) {
        const zoom = api.getZoom();
        const centerPx = projectLatLng(api.getCenter(), zoom);
        const pointPx = projectLatLng(latlng, zoom);
        const size = api.getSize();
        return new Point(pointPx.x - centerPx.x + size.x / 2, pointPx.y - centerPx.y + size.y / 2);
      },

      containerPointToLatLng(point) {
        const zoom = api.getZoom();
        const centerPx = projectLatLng(api.getCenter(), zoom);
        const size = api.getSize();
        const p = toPoint(point);
        return unprojectPoint(
          new Point(centerPx.x + p.x - size.x / 2, centerPx.y + p.y - size.y / 2),
          zoom
        );
      },

      distance(a, b) {
        return toLatLng(a).distanceTo(toLatLng(b));
      },

      getBounds() {
        const zoom = api.getZoom();
        const centerPx = projectLatLng(api.getCenter(), zoom);
        const size = api.getSize();
        const sw = unprojectPoint(new Point(centerPx.x - size.x / 2, centerPx.y + size.y / 2), zoom);
        const ne = unprojectPoint(new Point(centerPx.x + size.x / 2, centerPx.y - size.y / 2), zoom);
        return new LatLngBounds(sw, ne);
      },

      hasLayer(layer) {
        return Boolean(layer && layer._map === api);
      },

      addLayer(layer) {
        return api._addLayer(layer);
      },

      removeLayer(layer) {
        return api._removeLayer(layer);
      },

      _addLayer(layer) {
        if (!layer) return api;
        if (layer._isLayerGroup) {
          layer._map = api;
          if (typeof layer.eachLayer === 'function') {
            layer.eachLayer((child) => api._addLayer(child));
          }
          return api;
        }
        if (layer._map === api) return api;
        layer._map = api;
        if (typeof layer._addToMap === 'function') layer._addToMap(api);
        return api;
      },

      _removeLayer(layer) {
        if (!layer) return api;
        if (layer._isLayerGroup) {
          layer._map = null;
          if (typeof layer.eachLayer === 'function') {
            layer.eachLayer((child) => api._removeLayer(child));
          }
          return api;
        }
        if (layer._map === api) layer._map = null;
        if (typeof layer._removeFromMap === 'function') layer._removeFromMap(api);
        return api;
      },

      setView(center, zoom) {
        return applyView(center, zoom, { animate: false });
      },

      flyTo(center, zoom, options) {
        const opts = options || {};
        return applyView(center, zoom, {
          animate: opts.animate !== false,
          duration: parseDurationMs(opts.duration, 650)
        });
      },

      panTo(center, options) {
        const opts = options || {};
        return applyView(center, api.getZoom(), {
          animate: opts.animate !== false,
          duration: parseDurationMs(opts.duration, 450)
        });
      },

      panBy(offset, options) {
        const opts = options || {};
        const p = toPoint(offset);
        const zoom = api.getZoom();
        const centerPx = projectLatLng(api.getCenter(), zoom);
        return applyView(unprojectPoint(new Point(centerPx.x - p.x, centerPx.y - p.y), zoom), zoom, {
          animate: opts.animate !== false,
          duration: parseDurationMs(opts.duration, 300)
        });
      },

      setZoom(zoom, options) {
        const opts = options || {};
        return applyView(api.getCenter(), zoom, {
          animate: opts.animate !== false,
          duration: parseDurationMs(opts.duration, 220)
        });
      },

      zoomIn() {
        return applyView(api.getCenter(), api.getZoom() + 1, {
          animate: true,
          duration: prefersReducedMotion ? 0 : 220
        });
      },

      zoomOut() {
        return applyView(api.getCenter(), api.getZoom() - 1, {
          animate: true,
          duration: prefersReducedMotion ? 0 : 220
        });
      },

      fitBounds(bounds, options) {
        const opts = options || {};
        if (!viewState.applyingInitial) leaveInitialOverview();
        if (!bounds || typeof bounds.getSouthWest !== 'function' || !bounds.isValid()) return api;
        const size = api.getSize();
        if (!(size.x > 0) || !(size.y > 0)) return api;

        const sw = bounds.getSouthWest();
        const ne = bounds.getNorthEast();
        const padTL = toPoint(opts.paddingTopLeft || [0, 0]);
        const padBR = toPoint(opts.paddingBottomRight || [0, 0]);
        const availW = Math.max(40, size.x - padTL.x - padBR.x);
        const availH = Math.max(40, size.y - padTL.y - padBR.y);

        const sw0 = projectLatLng(sw, 0);
        const ne0 = projectLatLng(ne, 0);
        const boundsW = Math.abs(ne0.x - sw0.x);
        const boundsH = Math.abs(sw0.y - ne0.y);
        let zoom = MAX_ZOOM;
        if (boundsW > 1e-6) zoom = Math.min(zoom, Math.log2(availW / boundsW));
        if (boundsH > 1e-6) zoom = Math.min(zoom, Math.log2(availH / boundsH));
        if (Number.isFinite(Number(opts.maxZoom))) zoom = Math.min(zoom, Number(opts.maxZoom));
        zoom = clampZoom(zoom);

        const swZ = projectLatLng(sw, zoom);
        const neZ = projectLatLng(ne, zoom);
        const mid = new Point((swZ.x + neZ.x) / 2, (swZ.y + neZ.y) / 2);
        const desiredX = padTL.x + availW / 2;
        const desiredY = padTL.y + availH / 2;
        const centerPx = new Point(
          mid.x + (size.x / 2 - desiredX),
          mid.y + (size.y / 2 - desiredY)
        );
        const center = unprojectPoint(centerPx, zoom);

        return applyView(center, zoom, {
          animate: opts.animate !== false && !prefersReducedMotion,
          duration: parseDurationMs(opts.duration, 650)
        });
      },

      flyToBounds(bounds, options) {
        return api.fitBounds(bounds, options);
      },

      closePopup() {
        if (activePopup) activePopup.close();
        activePopup = null;
        activePopupToken += 1;
        api._activePopupToken = activePopupToken;
      },

      invalidateSize() {
        try {
          window.google.maps.event.trigger(googleMap, 'resize');
        } catch (error) {
          // The map may already be torn down while the page unloads.
        }
        emit('resize');
        return api;
      },

      getHeading() {
        try {
          const value = Number(googleMap.getHeading());
          return Number.isFinite(value) ? normalizeBearing(value) : 0;
        } catch (error) {
          return 0;
        }
      },

      setHeading(value) {
        try {
          if (typeof googleMap.setHeading === 'function') googleMap.setHeading(normalizeBearing(value));
        } catch (error) {
          // Heading requires a vector map; ignore on raster fallback.
        }
        updateMapCameraUI();
        return api;
      },

      getTilt() {
        try {
          const value = Number(googleMap.getTilt());
          return Number.isFinite(value) ? value : 0;
        } catch (error) {
          return 0;
        }
      },

      setTilt(value) {
        try {
          if (typeof googleMap.setTilt === 'function') googleMap.setTilt(clampNumber(Number(value) || 0, 0, 67.5));
        } catch (error) {
          // Tilt requires a vector map; ignore on raster fallback.
        }
        updateMapCameraUI();
        return api;
      },

      _openPopup(popup) {
        if (!popup) return;
        if (activePopup && activePopup !== popup) activePopup.close();
        activePopup = popup;
        activePopupToken += 1;
        api._activePopupToken = activePopupToken;
        popup._openOn(api, activePopupToken);
      },

      _autoPanForElement(element, options) {
        const opts = options || {};
        window.requestAnimationFrame(() => {
          if (!element || !element.isConnected) return;
          const size = api.getSize();
          if (!(size.x > 0) || !(size.y > 0)) return;
          const mapRect = container.getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const topLeft = opts.autoPanPaddingTopLeft ? toPoint(opts.autoPanPaddingTopLeft) : new Point(18, 92);
          const bottomRight = opts.autoPanPaddingBottomRight ? toPoint(opts.autoPanPaddingBottomRight) : new Point(18, 62);
          const leftPad = Math.max(12, topLeft.x || 18);
          const topPad = Math.max(12, topLeft.y || 92);
          const rightPad = Math.max(12, bottomRight.x || 18);
          const bottomPad = Math.max(12, bottomRight.y || 62);

          let dx = 0;
          let dy = 0;
          if (rect.left < mapRect.left + leftPad) dx = mapRect.left + leftPad - rect.left;
          else if (rect.right > mapRect.right - rightPad) dx = mapRect.right - rightPad - rect.right;
          if (rect.top < mapRect.top + topPad) dy = mapRect.top + topPad - rect.top;
          else if (rect.bottom > mapRect.bottom - bottomPad) dy = mapRect.bottom - bottomPad - rect.bottom;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

          const zoom = api.getZoom();
          const centerPx = projectLatLng(api.getCenter(), zoom);
          const nextCenter = unprojectPoint(new Point(centerPx.x - dx, centerPx.y - dy), zoom);
          applyView(nextCenter, zoom, { animate: false, silentStart: true });
        });
      }
    };

    function emit(name, payload) {
      const list = listeners.get(name);
      if (!list || !list.length) return;
      list.slice().forEach((handler) => {
        try {
          handler(payload);
        } catch (error) {
          window.setTimeout(() => {
            throw error;
          }, 0);
        }
      });
    }

    function cancelViewAnimation() {
      if (viewAnimationFrame) cancelAnimationFrame(viewAnimationFrame);
      viewAnimationFrame = 0;
    }

    function scheduleMoveEndFallback() {
      window.clearTimeout(moveEndFallbackTimer);
      moveEndFallbackTimer = window.setTimeout(() => {
        moveEndFallbackTimer = 0;
        emit('moveend');
        emit('zoomend');
      }, 180);
    }

    function animateView(targetCenter, targetZoom, durationMs) {
      cancelViewAnimation();
      const startCenter = api.getCenter();
      const startZoom = api.getZoom();
      const token = ++viewAnimationToken;
      const startedAt = performance.now();
      const duration = Math.max(1, durationMs);

      const step = (now) => {
        if (token !== viewAnimationToken) return;
        const t = clampNumber((now - startedAt) / duration, 0, 1);
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const lat = startCenter.lat + (targetCenter.lat - startCenter.lat) * eased;
        const lng = startCenter.lng + (targetCenter.lng - startCenter.lng) * eased;
        const zoom = startZoom + (targetZoom - startZoom) * eased;
        googleMap.setOptions({ center: { lat, lng }, zoom });
        if (t < 1) {
          viewAnimationFrame = requestAnimationFrame(step);
          return;
        }
        viewAnimationFrame = 0;
        googleMap.setOptions({
          center: { lat: targetCenter.lat, lng: targetCenter.lng },
          zoom: targetZoom
        });
        emit('move');
        emit('zoom');
        emit('moveend');
        emit('zoomend');
      };
      viewAnimationFrame = requestAnimationFrame(step);
    }

    let viewAnimationToken = 0;

    function applyView(center, zoom, options) {
      const opts = options || {};
      const target = toLatLng(center);
      const z = clampZoom(zoom);
      const size = api.getSize();
      const clamped = clampCenterToPhilippines(target, z, size) || target;
      const finalCenter = new LatLng(clamped.lat, clamped.lng);
      const shouldAnimate =
        opts.animate !== false &&
        !opts.silentStart &&
        !prefersReducedMotion &&
        Number(opts.duration) > 0;

      cancelViewAnimation();
      viewAnimationToken += 1;
      if (!opts.silentStart) {
        emit('movestart');
        emit('zoomstart');
      }

      if (shouldAnimate) {
        animateView(finalCenter, z, Number(opts.duration));
      } else {
        googleMap.setOptions({
          center: { lat: finalCenter.lat, lng: finalCenter.lng },
          zoom: z
        });
        emit('move');
        emit('zoom');
        scheduleMoveEndFallback();
      }
      return api;
    }

    api._activePopup = null;
    api._onPopupClose = (popup) => {
      if (activePopup === popup) activePopup = null;
    };

    // Wire Google map events into the small map event API used by the rest of
    // the app (click, dragstart, moveend, zoomend, ...).
    window.google.maps.event.addListener(googleMap, 'click', (event) => {
      api.closePopup();
      emit('click', {
        latlng: new LatLng(event.latLng.lat(), event.latLng.lng()),
        originalEvent: event.domEvent
      });
    });

    window.google.maps.event.addListener(googleMap, 'dblclick', (event) => {
      emit('dblclick', {
        latlng: event.latLng
          ? new LatLng(event.latLng.lat(), event.latLng.lng())
          : api.getCenter(),
        originalEvent: event.domEvent
      });
    });

    window.google.maps.event.addListener(googleMap, 'dragstart', () => {
      cancelViewAnimation();
      viewAnimationToken += 1;
      emit('dragstart');
      emit('movestart');
    });

    window.google.maps.event.addListener(googleMap, 'dragend', () => {
      emit('dragend');
    });

    window.google.maps.event.addListener(googleMap, 'bounds_changed', () => {
      emit('move');
      emit('zoom');
    });

    window.google.maps.event.addListener(googleMap, 'zoom_changed', () => {
      emit('zoom');
      emit('zoomanim');
    });

    window.google.maps.event.addListener(googleMap, 'idle', () => {
      if (!viewState.applyingInitial && !viewState.initialOverview) {
        enforcePhilippinesViewport();
      }
      updateMapCameraUI();
      emit('moveend');
      emit('zoomend');
      emit('idle');
    });

    ['heading_changed', 'tilt_changed'].forEach((eventName) => {
      try {
        window.google.maps.event.addListener(googleMap, eventName, updateMapCameraUI);
      } catch (error) {
        // Older raster maps may not expose heading/tilt events.
      }
    });

    container.addEventListener(
      'wheel',
      () => {
        cancelViewAnimation();
        viewAnimationToken += 1;
      },
      { passive: true }
    );
    container.addEventListener(
      'touchstart',
      () => {
        cancelViewAnimation();
        viewAnimationToken += 1;
      },
      { passive: true }
    );

    // Hide the loading chip as soon as Google Maps has rendered its first tiles.
    let mapReady = false;
    const markMapReady = () => {
      if (mapReady) return;
      mapReady = true;
      if (els.mapLoading) els.mapLoading.classList.add('is-hidden');
    };
    window.google.maps.event.addListenerOnce(googleMap, 'tilesloaded', markMapReady);
    window.google.maps.event.addListenerOnce(googleMap, 'idle', markMapReady);
    window.setTimeout(markMapReady, 3500);

    return api;
  }

  const map = createMapFacade(els.map);

  /* ------------------------------------------------------------------------
     Map overlays — markers, popups, circles, polylines and layer groups
     ------------------------------------------------------------------------ */

  function createOverlayView(onAdd, onDraw, onRemove) {
    const overlay = new window.google.maps.OverlayView();
    overlay.onAdd = function onAddOverlay() {
      onAdd(this.getPanes());
    };
    overlay.draw = function drawOverlay() {
      onDraw(this.getProjection());
    };
    overlay.onRemove = function onRemoveOverlay() {
      onRemove();
    };
    return overlay;
  }

  function createTooltipElement(html, options) {
    const tip = document.createElement('div');
    const extra = (options && options.className) || '';
    tip.className = `waypoint-tooltip waypoint-tooltip--top ${extra}`.trim();
    tip.innerHTML = html || '';
    tip.setAttribute('aria-hidden', 'true');
    return tip;
  }

  function createMarker(latlng, options) {
    const opts = options || {};
    let icon = opts.icon || {};
    let position = toLatLng(latlng);
    let popup = null;
    let tooltipEl = null;
    let overlay = null;
    let ownerMap = null;

    const element = document.createElement('div');
    element.className = `waypoint-marker ${icon.className || ''}`.trim();
    element.innerHTML = icon.html || '';
    if (Array.isArray(icon.iconSize)) {
      element.style.width = `${icon.iconSize[0]}px`;
      element.style.height = `${icon.iconSize[1]}px`;
    }
    const anchor = Array.isArray(icon.iconAnchor) ? icon.iconAnchor : [0, 0];
    element.style.transform = `translate(${-anchor[0]}px, ${-anchor[1]}px)`;
    if (typeof opts.zIndexOffset === 'number') {
      element.style.zIndex = String(100 + opts.zIndexOffset);
    }
    if (opts.title) element.title = opts.title;
    if (opts.alt) element.setAttribute('aria-label', opts.alt);
    if (opts.keyboard === false || opts.interactive === false) {
      element.removeAttribute('tabindex');
      element.style.pointerEvents = 'none';
    } else {
      element.tabIndex = 0;
      element.setAttribute('role', 'button');
    }
    if (opts.keyboard !== false && opts.interactive !== false) {
      if (!opts.alt && opts.title) element.setAttribute('aria-label', opts.title);
    }

    element.addEventListener('click', (event) => {
      event.stopPropagation();
      if (opts.interactive === false) return;
      if (popup) marker.openPopup();
    });
    element.addEventListener('keydown', (event) => {
      if (opts.keyboard === false || opts.interactive === false) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (popup) marker.openPopup();
    });

    const marker = {
      _map: null,
      _isLayer: true,

      get _isWaypointMarker() {
        return true;
      },

      getLatLng() {
        return position;
      },

      setLatLng(next) {
        position = toLatLng(next);
        if (overlay) overlay.draw();
        if (popup && popup._owner === marker) popup.setLatLng(position);
        return marker;
      },

      getElement() {
        return element;
      },

      setZIndex(zIndex) {
        element.style.zIndex = String(zIndex);
        return marker;
      },

      setIcon(nextIcon) {
        icon = nextIcon || {};
        element.className = `waypoint-marker ${icon.className || ''}`.trim();
        element.innerHTML = icon.html || '';
        if (Array.isArray(icon.iconSize)) {
          element.style.width = `${icon.iconSize[0]}px`;
          element.style.height = `${icon.iconSize[1]}px`;
        }
        const nextAnchor = Array.isArray(icon.iconAnchor) ? icon.iconAnchor : [0, 0];
        element.style.transform = `translate(${-nextAnchor[0]}px, ${-nextAnchor[1]}px)`;
        renderTooltip();
        return marker;
      },

      bindPopup(nextPopup) {
        if (!nextPopup) return marker;
        popup = typeof nextPopup === 'string' ? geo.popup().setContent(nextPopup) : nextPopup;
        popup._owner = marker;
        return marker;
      },

      unbindPopup() {
        if (marker.isPopupOpen()) popup.close();
        popup = null;
        return marker;
      },

      getPopup() {
        return popup;
      },

      openPopup() {
        if (!popup) return marker;
        popup._anchorOffset = Array.isArray(icon.popupAnchor) ? icon.popupAnchor : [0, 0];
        popup.setLatLng(position);
        if (ownerMap) ownerMap._openPopup(popup);
        return marker;
      },

      closePopup() {
        if (popup) popup.close();
        return marker;
      },

      isPopupOpen() {
        return Boolean(popup && popup._open);
      },

      bindTooltip(html, tooltipOptions) {
        if (tooltipEl && tooltipEl.parentNode) tooltipEl.parentNode.removeChild(tooltipEl);
        tooltipEl = createTooltipElement(html, tooltipOptions);
        renderTooltip();
        return marker;
      },

      getTooltip() {
        return tooltipEl;
      },

      addTo(target) {
        if (!target) return marker;
        if (typeof target.addLayer === 'function') target.addLayer(marker);
        return marker;
      },

      remove() {
        if (ownerMap) ownerMap._removeLayer(marker);
        return marker;
      },

      _addToMap(mapInstance) {
        ownerMap = mapInstance;
        if (!overlay) {
          overlay = createOverlayView(
            (panes) => {
              if (panes && panes.overlayMouseTarget) panes.overlayMouseTarget.appendChild(element);
            },
            (projection) => {
              if (!projection) return;
              const point = projection.fromLatLngToDivPixel(
                new window.google.maps.LatLng(position.lat, position.lng)
              );
              if (!point) return;
              element.style.left = `${point.x}px`;
              element.style.top = `${point.y}px`;
            },
            () => {
              if (element.parentNode) element.parentNode.removeChild(element);
            }
          );
        }
        overlay.setMap(googleMap);
      },

      _removeFromMap() {
        ownerMap = null;
        if (marker.isPopupOpen()) popup.close();
        if (overlay) {
          overlay.setMap(null);
          overlay = null;
        }
      }
    };

    function renderTooltip() {
      if (!tooltipEl) return;
      if (tooltipEl.parentNode !== element) element.appendChild(tooltipEl);
    }

    if (opts.tooltip) marker.bindTooltip(opts.tooltip.html, opts.tooltip.options);

    return marker;
  }

  function createPopup(options) {
    const opts = options || {};
    const root = document.createElement('div');
    root.className = `waypoint-popup-shell ${opts.className || 'waypoint-popup'}`.trim();
    root.setAttribute('role', 'dialog');
    root.style.maxWidth = `${Math.max(220, Number(opts.maxWidth) || 300)}px`;

    const wrapper = document.createElement('div');
    wrapper.className = 'waypoint-popup-wrapper';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'waypoint-popup-close';
    closeBtn.setAttribute('aria-label', 'Close popup');
    closeBtn.innerHTML = '&times;';

    const contentEl = document.createElement('div');
    contentEl.className = 'waypoint-popup-content';

    const tipEl = document.createElement('div');
    tipEl.className = 'waypoint-popup-tip';

    wrapper.append(closeBtn, contentEl);
    root.append(wrapper, tipEl);

    let content = '';
    let position = null;
    let open = false;
    let overlay = null;
    let ownerMap = null;

    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      popup.close();
    });
    root.addEventListener('click', (event) => {
      event.stopPropagation();
    });

    const popup = {
      _open: false,
      _owner: null,
      _anchorOffset: [0, 0],
      _isLayer: true,

      setContent(nextContent) {
        content = nextContent;
        if (content instanceof Node) {
          contentEl.replaceChildren(content);
        } else if (content === null || content === undefined) {
          contentEl.replaceChildren();
        } else {
          contentEl.innerHTML = String(content);
        }
        if (open) {
          if (overlay) overlay.draw();
          if (ownerMap) ownerMap._autoPanForElement(root, opts);
        }
        return popup;
      },

      getContent() {
        return content;
      },

      setLatLng(next) {
        position = toLatLng(next);
        if (overlay) overlay.draw();
        return popup;
      },

      getLatLng() {
        return position;
      },

      addTo() {
        return popup;
      },

      openOn(mapInstance) {
        if (mapInstance && typeof mapInstance._openPopup === 'function') mapInstance._openPopup(popup);
        return popup;
      },

      close() {
        if (!open) return popup;
        open = false;
        popup._open = false;
        if (overlay) {
          overlay.setMap(null);
          overlay = null;
        }
        if (root.parentNode) root.parentNode.removeChild(root);
        if (ownerMap && typeof ownerMap._onPopupClose === 'function') ownerMap._onPopupClose(popup);
        ownerMap = null;
        return popup;
      },

      _openOn(mapInstance, token) {
        ownerMap = mapInstance;
        open = true;
        popup._open = true;
        if (!position) return;
        if (!overlay) {
          overlay = createOverlayView(
            (panes) => {
              if (panes && panes.floatPane) panes.floatPane.appendChild(root);
            },
            (projection) => {
              if (!projection || !position) return;
              const point = projection.fromLatLngToDivPixel(
                new window.google.maps.LatLng(position.lat, position.lng)
              );
              if (!point) return;
              const offset = popup._anchorOffset || [0, 0];
              root.style.left = `${point.x + (Number(offset[0]) || 0)}px`;
              root.style.top = `${point.y + (Number(offset[1]) || 0)}px`;
            },
            () => {
              if (root.parentNode) root.parentNode.removeChild(root);
            }
          );
        }
        overlay.setMap(googleMap);
        window.requestAnimationFrame(() => {
          if (!open) return;
          if (token && mapInstance._activePopupToken && token !== mapInstance._activePopupToken) return;
          if (overlay) overlay.draw();
          mapInstance._autoPanForElement(root, opts);
        });
      }
    };

    if (opts.content !== undefined) popup.setContent(opts.content);
    return popup;
  }

  function createCircle(latlng, options) {
    const opts = options || {};
    let center = toLatLng(latlng);
    let radius = Number(opts.radius) || 0;
    let circle = null;

    const api = {
      _map: null,
      _isLayer: true,

      setLatLng(next) {
        center = toLatLng(next);
        if (circle) circle.setCenter({ lat: center.lat, lng: center.lng });
        return api;
      },

      getLatLng() {
        return center;
      },

      setRadius(nextRadius) {
        radius = Number(nextRadius) || 0;
        if (circle) circle.setRadius(radius);
        return api;
      },

      addTo(target) {
        if (target && typeof target.addLayer === 'function') target.addLayer(api);
        return api;
      },

      _addToMap() {
        if (circle) return;
        circle = new window.google.maps.Circle({
          map: googleMap,
          center: { lat: center.lat, lng: center.lng },
          radius,
          strokeColor: opts.color || '#2563eb',
          strokeOpacity: Number.isFinite(Number(opts.opacity)) ? Number(opts.opacity) : 0.55,
          strokeWeight: Number.isFinite(Number(opts.weight)) ? Number(opts.weight) : 1.5,
          fillColor: opts.fillColor || '#3b82f6',
          fillOpacity: Number.isFinite(Number(opts.fillOpacity)) ? Number(opts.fillOpacity) : 0.1,
          clickable: opts.interactive === true,
          zIndex: 5
        });
      },

      _removeFromMap() {
        if (circle) {
          circle.setMap(null);
          circle = null;
        }
      }
    };
    return api;
  }

  function createPolyline(latlngs, options) {
    const opts = options || {};
    let path = [];
    eachLatLng(latlngs, (ll) => {
      path.push({ lat: ll.lat, lng: ll.lng });
    });
    let line = null;

    const api = {
      _map: null,
      _isLayer: true,

      setLatLngs(nextLatLngs) {
        path = [];
        eachLatLng(nextLatLngs, (ll) => {
          path.push({ lat: ll.lat, lng: ll.lng });
        });
        if (line) line.setPath(path);
        return api;
      },

      addTo(target) {
        if (target && typeof target.addLayer === 'function') target.addLayer(api);
        return api;
      },

      _addToMap() {
        if (line) return;
        line = new window.google.maps.Polyline({
          map: googleMap,
          path,
          strokeColor: opts.color || '#2563eb',
          strokeOpacity: Number.isFinite(Number(opts.opacity)) ? Number(opts.opacity) : 1,
          strokeWeight: Number.isFinite(Number(opts.weight)) ? Number(opts.weight) : 4,
          clickable: opts.interactive === true,
          zIndex: Number.isFinite(Number(opts.zIndex)) ? Number(opts.zIndex) : 10
        });
      },

      _removeFromMap() {
        if (line) {
          line.setMap(null);
          line = null;
        }
      }
    };
    return api;
  }

  function createLayerGroup() {
    const items = new Set();
    const group = {
      _map: null,
      _isLayerGroup: true,

      addTo(target) {
        if (target && typeof target.addLayer === 'function') target.addLayer(group);
        return group;
      },

      addLayer(layer) {
        if (!layer) return group;
        if (items.has(layer)) return group;
        items.add(layer);
        if (group._map) group._map._addLayer(layer);
        return group;
      },

      removeLayer(layer) {
        if (!layer || !items.has(layer)) return group;
        items.delete(layer);
        if (group._map) group._map._removeLayer(layer);
        return group;
      },

      clearLayers() {
        Array.from(items).forEach((layer) => group.removeLayer(layer));
        return group;
      },

      hasLayer(layer) {
        return items.has(layer);
      },

      eachLayer(callback) {
        items.forEach((layer) => callback(layer));
        return group;
      }
    };
    return group;
  }

  const geo = {
    LatLng,
    Point,
    latLng(lat, lng) {
      return new LatLng(lat, lng);
    },
    point(x, y) {
      return new Point(x, y);
    },
    latLngBounds(a, b) {
      return new LatLngBounds(a, b);
    },
    divIcon(options) {
      return Object.assign({}, options || {});
    },
    marker(latlng, options) {
      return createMarker(latlng, options);
    },
    popup(options) {
      return createPopup(options);
    },
    circle(latlng, options) {
      return createCircle(latlng, options);
    },
    polyline(latlngs, options) {
      return createPolyline(latlngs, options);
    },
    layerGroup() {
      return createLayerGroup();
    }
  };

  const layers = {
    accuracy: geo.layerGroup().addTo(map),
    routeLine: geo.layerGroup().addTo(map),
    search: geo.layerGroup().addTo(map),
    pins: geo.layerGroup().addTo(map),
    endpoints: geo.layerGroup().addTo(map),
    buses: geo.layerGroup().addTo(map),
    driver: geo.layerGroup().addTo(map)
  };

  /* ------------------------------------------------------------------------
     Philippines viewport limits + initial view
     ------------------------------------------------------------------------ */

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
    const ll = toLatLng(center);
    const z = clampZoom(Number.isFinite(Number(zoom)) ? Number(zoom) : map.getZoom());
    const viewSize = size || map.getSize();
    if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lng)) return ll;
    if (!viewSize || !(viewSize.x > 0) || !(viewSize.y > 0)) return ll;

    const centerPx = map.project(ll, z);
    const panNW = map.project(new LatLng(PH_VIEW.pan.north, PH_VIEW.pan.west), z);
    const panSE = map.project(new LatLng(PH_VIEW.pan.south, PH_VIEW.pan.east), z);

    const panMidY = (panNW.y + panSE.y) / 2;
    const panMidLat = map.unproject(new Point(0, panMidY), z).lat;
    const latPxFor = (degrees) =>
      Math.abs(
        map.project(new LatLng(panMidLat - degrees / 2, 0), z).y -
          map.project(new LatLng(panMidLat + degrees / 2, 0), z).y
      );
    const lngPxPerDegree = map.project(new LatLng(0, 1), z).x - map.project(new LatLng(0, 0), z).x;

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
    const clamped = map.unproject(new Point(x, y), z);
    return new LatLng(clamped.lat, clamped.lng);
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

    const nw0 = map.project(new LatLng(PH_VIEW.land.north, PH_VIEW.land.west), 0);
    const se0 = map.project(new LatLng(PH_VIEW.land.south, PH_VIEW.land.east), 0);
    const boundsW = se0.x - nw0.x;
    const boundsH = se0.y - nw0.y;
    const snap = 0.25;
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

    const nw = map.project(new LatLng(PH_VIEW.land.north, PH_VIEW.land.west), zoom);
    const se = map.project(new LatLng(PH_VIEW.land.south, PH_VIEW.land.east), zoom);
    const centerPx = new Point(
      (nw.x + se.x) / 2 + (size.x / 2 - desiredX),
      (nw.y + se.y) / 2 + (size.y / 2 - desiredY)
    );
    const rawCenter = map.unproject(centerPx, zoom);
    const center = clampCenterToPhilippines(rawCenter, zoom, size);
    return { center, zoom };
  }

  function landingBackdropZoom() {
    return window.innerWidth < 1000 ? Math.max(13, CONFIG.landingZoom - 0.5) : CONFIG.landingZoom;
  }

  // The guest landing keeps the original blurred city-scale map backdrop
  // (Tangub City, Misamis Occidental) behind its card.
  function computeLandingBackdropView() {
    const zoom = clampZoom(landingBackdropZoom());
    const center = clampCenterToPhilippines(new LatLng(CONFIG.landingCenter), zoom, map.getSize());
    return { center, zoom };
  }

  function applyCameraView(view) {
    viewState.applyingInitial = true;
    try {
      map.setView(view.center, view.zoom);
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

  function enforcePhilippinesViewport() {
    const z = map.getZoom();
    const current = map.getCenter();
    const clamped = clampCenterToPhilippines(current, z, map.getSize());
    if (!clamped || clamped.distanceTo(current) < 0.5) return;
    const wasApplying = viewState.applyingInitial;
    viewState.applyingInitial = true;
    try {
      map.setView(clamped, z);
    } finally {
      viewState.applyingInitial = wasApplying;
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

  /* ------------------------------------------------------------------------
     Basemap switching — Google hybrid satellite / roadmap
     ------------------------------------------------------------------------ */

  const BASEMAP_MODES = ['satellite', 'map'];
  const basemap = {
    mode: BASEMAP_MODES.includes(CONFIG.defaultBasemap) ? CONFIG.defaultBasemap : 'satellite',
    switching: false,
    token: 0
  };

  function updateBasemapUI() {
    const satellite = basemap.mode === 'satellite';
    if (els.basemapSwitch) {
      els.basemapSwitch.classList.toggle('is-busy', basemap.switching);
      els.basemapSwitch.setAttribute('aria-busy', String(basemap.switching));
    }
    if (els.basemapSatellite) {
      els.basemapSatellite.classList.toggle('is-active', satellite);
      els.basemapSatellite.setAttribute('aria-pressed', satellite ? 'true' : 'false');
    }
    if (els.basemapStreet) {
      els.basemapStreet.classList.toggle('is-active', !satellite);
      els.basemapStreet.setAttribute('aria-pressed', !satellite ? 'true' : 'false');
    }
    document.body.dataset.basemap = basemap.mode;
  }

  function finishBasemapSwitch(token) {
    if (token !== basemap.token || !basemap.switching) return;
    basemap.switching = false;
    updateBasemapUI();
  }

  function setBasemapMode(mode) {
    if (!BASEMAP_MODES.includes(mode) || basemap.switching) return;
    if (mode === basemap.mode) return;
    basemap.mode = mode;
    basemap.switching = true;
    basemap.token += 1;
    const token = basemap.token;
    updateBasemapUI();
    try {
      googleMap.setMapTypeId(
        mode === 'satellite'
          ? window.google.maps.MapTypeId.HYBRID
          : window.google.maps.MapTypeId.ROADMAP
      );
    } catch (error) {
      // Keep the current map type if Google rejects the switch.
    }
    window.google.maps.event.addListenerOnce(googleMap, 'idle', () => finishBasemapSwitch(token));
    window.setTimeout(() => finishBasemapSwitch(token), 1400);
  }

  /* ------------------------------------------------------------------------
     Zoom distance readout
     ------------------------------------------------------------------------ */

  function zoomDistanceMeters(zoom) {
    const z = Number(zoom);
    if (!Number.isFinite(z)) return 0;
    const center = map.getCenter();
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
    const normalized = meters / magnitude;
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
    const meters = zoomDistanceMeters(map.getZoom());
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

  /* ------------------------------------------------------------------------
     Map camera controls (Google vector heading / tilt)
     ------------------------------------------------------------------------ */

  function cameraAvailable() {
    if (!googleMap || typeof googleMap.setTilt !== 'function' || typeof googleMap.setHeading !== 'function') {
      return false;
    }
    try {
      const type = typeof googleMap.getRenderingType === 'function' ? googleMap.getRenderingType() : null;
      if (type && String(type).toUpperCase() === 'RASTER') return false;
    } catch (error) {
      return false;
    }
    return true;
  }

  function resetMapCameraHard() {
    camera.bearing = 0;
    camera.pitch = 0;
    camera.active = false;
    map.setHeading(0);
    map.setTilt(0);
  }

  function updateMapCameraUI() {
    const heading = map.getHeading();
    const pitch = map.getTilt();
    const available = cameraAvailable();
    camera.bearing = heading;
    camera.pitch = pitch;
    camera.active = heading > 0.05 || pitch > 0.05;
    if (els.compassBtn) {
      els.compassBtn.disabled = !available;
      els.compassBtn.classList.toggle('is-unavailable', !available);
    }
    if (els.tiltBtn) {
      els.tiltBtn.disabled = !available;
      els.tiltBtn.classList.toggle('is-unavailable', !available);
    }
    if (els.compassNeedle) {
      const transform = heading ? `rotate(${-heading} 18 18)` : '';
      els.compassNeedle.setAttribute('transform', transform);
    }
    if (els.tiltBtn) {
      const on = pitch > 0.5;
      els.tiltBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      els.tiltBtn.classList.toggle('is-active', on);
      if (els.tiltBtn.hasAttribute('data-tooltip')) {
        els.tiltBtn.setAttribute('data-tooltip', on ? 'Flatten map' : 'Tilt map');
      }
    }
    updateZoomDistanceLabel();
  }

  function initMapCameraControls() {
    if (els.compassBtn) {
      els.compassBtn.addEventListener('click', () => {
        map.setHeading(0);
        map.setTilt(0);
        updateMapCameraUI();
      });
    }
    if (els.tiltBtn) {
      els.tiltBtn.addEventListener('click', () => {
        const current = map.getTilt();
        map.setTilt(current > 0.5 ? 0 : 45);
        updateMapCameraUI();
      });
    }
    updateMapCameraUI();
  }

  function setMarkerDirection(marker, heading, moving) {
    const element = marker && typeof marker.getElement === 'function' ? marker.getElement() : null;
    if (!element) return;
    const numeric = Number(heading);
    const hasHeading =
      heading !== null &&
      heading !== undefined &&
      heading !== '' &&
      Number.isFinite(numeric);
    const active = moving === true && hasHeading;
    if (active) {
      const headingEl = element.querySelector('.marker-heading');
      if (headingEl) {
        const mapHeading = map.getHeading();
        const angle = (((numeric - mapHeading) % 360) + 360) % 360;
        headingEl.style.transform = `rotate(${angle.toFixed(2)}deg)`;
      }
    }
    element.classList.toggle('is-moving', active);
  }

  /* ------------------------------------------------------------------------
     Map startup
     ------------------------------------------------------------------------ */

  window.gm_authFailure = function handleGoogleMapsAuthFailure() {
    if (!els.mapLoading) return;
    els.mapLoading.classList.remove('is-hidden');
    els.mapLoading.textContent = 'Google Maps could not verify the API key. Check the key restrictions and enabled APIs.';
  };

  window.__WM_DEBUG__ = { map, googleMap, basemap, camera };

  updateBasemapUI();
  applyInitialView();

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
     Geocoding (Google Geocoding) — explicit searches only, serialized
     ------------------------------------------------------------------------ */

  const geocodeCache = new Map();
  let geocodeQueue = Promise.resolve();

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

  const GOOGLE_PLACE_TYPES = Object.freeze({
    locality: { type: 'city', rawClass: 'place' },
    postal_town: { type: 'city', rawClass: 'place' },
    administrative_area_level_1: { type: 'state', rawClass: 'place' },
    administrative_area_level_2: { type: 'county', rawClass: 'place' },
    administrative_area_level_3: { type: 'municipality', rawClass: 'place' },
    administrative_area_level_4: { type: 'suburb', rawClass: 'place' },
    administrative_area_level_5: { type: 'neighbourhood', rawClass: 'place' },
    country: { type: 'country', rawClass: 'place' },
    colloquial_area: { type: 'neighbourhood', rawClass: 'place' },
    neighborhood: { type: 'neighbourhood', rawClass: 'place' },
    sublocality: { type: 'neighbourhood', rawClass: 'place' },
    route: { type: 'road', rawClass: 'highway' },
    street_address: { type: 'address', rawClass: 'address' },
    premise: { type: 'building', rawClass: 'building' },
    subpremise: { type: 'address', rawClass: 'address' },
    postal_code: { type: 'postcode', rawClass: 'postcode' },
    natural_feature: { type: 'natural', rawClass: 'natural' },
    park: { type: 'park', rawClass: 'leisure' },
    airport: { type: 'airport', rawClass: 'aeroway' },
    transit_station: { type: 'station', rawClass: 'railway' },
    bus_station: { type: 'bus_station', rawClass: 'amenity' },
    train_station: { type: 'station', rawClass: 'railway' },
    lodging: { type: 'hotel', rawClass: 'tourism' },
    restaurant: { type: 'restaurant', rawClass: 'amenity' },
    cafe: { type: 'cafe', rawClass: 'amenity' },
    school: { type: 'school', rawClass: 'amenity' },
    university: { type: 'university', rawClass: 'amenity' },
    hospital: { type: 'hospital', rawClass: 'amenity' },
    pharmacy: { type: 'pharmacy', rawClass: 'amenity' },
    bank: { type: 'bank', rawClass: 'amenity' },
    atm: { type: 'atm', rawClass: 'amenity' },
    point_of_interest: { type: 'place', rawClass: 'poi' },
    establishment: { type: 'place', rawClass: 'poi' }
  });

  function legacyPlaceMeta(types) {
    const list = Array.isArray(types) ? types : [];
    for (let i = 0; i < list.length; i += 1) {
      const mapped = GOOGLE_PLACE_TYPES[list[i]];
      if (mapped) return mapped;
    }
    return { type: list[0] || 'place', rawClass: list[0] || 'poi' };
  }

  function googleResultToPlace(result) {
    const location = result && result.geometry && result.geometry.location;
    if (!location) return null;
    const lat = typeof location.lat === 'function' ? location.lat() : Number(location.lat);
    const lng = typeof location.lng === 'function' ? location.lng() : Number(location.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const meta = legacyPlaceMeta(result.types);
    const viewport = result.geometry.viewport || result.geometry.bounds || null;
    let boundingbox = null;
    if (viewport && typeof viewport.getSouthWest === 'function') {
      const sw = viewport.getSouthWest();
      const ne = viewport.getNorthEast();
      boundingbox = [sw.lat(), ne.lat(), sw.lng(), ne.lng()];
    }

    return {
      name: '',
      display_name: result.formatted_address || `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
      lat: String(lat),
      lon: String(lng),
      class: meta.rawClass,
      type: meta.type,
      addresstype: meta.type,
      boundingbox
    };
  }

  function geocode(query, signal) {
    const cleaned = String(query).trim().replace(/\s+/g, ' ').slice(0, 160);
    const coordinates = parseCoordinates(cleaned);
    if (coordinates) return Promise.resolve([coordinates]);

    const key = cleaned.toLowerCase();
    if (geocodeCache.has(key)) return Promise.resolve(geocodeCache.get(key));

    const task = () => new Promise((resolve, reject) => {
      const finish = (callback, value) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        callback(value);
      };
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      if (!window.google || !window.google.maps || typeof window.google.maps.Geocoder !== 'function') {
        const unavailable = new Error('Geocoder unavailable');
        unavailable.userMessage = 'Search is currently unavailable. Please reload the page and try again.';
        reject(unavailable);
        return;
      }

      const onAbort = () => {
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      let geocoder;
      try {
        geocoder = new window.google.maps.Geocoder();
      } catch (error) {
        finish(reject, Object.assign(new Error('Geocoder unavailable'), {
          userMessage: 'Search is currently unavailable. Please reload the page and try again.'
        }));
        return;
      }

      geocoder.geocode({ address: cleaned, region: 'PH' }, (results, status) => {
        if (signal && signal.aborted) {
          finish(reject, new DOMException('Aborted', 'AbortError'));
          return;
        }
        if (status === 'OK' && Array.isArray(results)) {
          const places = results.map(googleResultToPlace).filter(Boolean).slice(0, 6);
          geocodeCache.set(key, places);
          if (geocodeCache.size > 40) {
            const oldestKey = geocodeCache.keys().next().value;
            geocodeCache.delete(oldestKey);
          }
          finish(resolve, places);
          return;
        }
        if (status === 'ZERO_RESULTS') {
          finish(resolve, []);
          return;
        }
        let userMessage = 'Search is temporarily unavailable. Please try again in a moment.';
        if (status === 'OVER_QUERY_LIMIT') {
          userMessage = 'Too many searches were sent at once. Wait a moment and try again.';
        } else if (status === 'REQUEST_DENIED') {
          userMessage = 'Search is not available right now. Check that the Google Geocoding API is enabled for this site.';
        } else if (status === 'INVALID_REQUEST') {
          userMessage = 'That search could not be understood. Try a different place or address.';
        }
        const geocodeError = new Error(`Geocoder status: ${status || 'UNKNOWN_ERROR'}`);
        geocodeError.userMessage = userMessage;
        finish(reject, geocodeError);
      });
    });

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
    return geo.divIcon({
      className: 'waypoint-div-icon',
      html,
      iconSize: [40, 50],
      iconAnchor: [20, 48],
      popupAnchor: [0, -44]
    });
  }

  function createRouteMarkerIcon(letter, color) {
    return geo.divIcon({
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
    return geo.divIcon({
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
      iconSize: [44, 60],
      iconAnchor: [22, 56],
      popupAnchor: [0, -56]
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
      autoPanPaddingTopLeft: geo.point(18, topPadding),
      autoPanPaddingBottomRight: geo.point(18, 62),
      closeButton: true,
      closeOnEscapeKey: true
    };
  }

  function attachPopup(marker, content) {
    marker.bindPopup(geo.popup(popupOptions()).setContent(content));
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
    const latlng = geo.latLng(point.lat, point.lng);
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
    const latlng = geo.latLng(point.lat, point.lng);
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
    const marker = geo.marker(latlng, {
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
      latlng: geo.latLng(lat, lng),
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
      state.userMarker = geo.marker(latlng, {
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
        state.userAccuracy = geo.circle(latlng, {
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
          offset: [0, -56],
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
      handleLocationSuccess(position, { auto: state.locateAuto });
      return;
    }
    // Stabilize first: the pin stays frozen while the device is stationary and
    // listeners (bus distances) receive the same settled position.
    const stabilized = passengerStabilizer.accept(fix.latlng.lat, fix.latlng.lng, fix.accuracy, fix.speed);
    const displayLatLng = geo.latLng(stabilized.lat, stabilized.lng);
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
    const token = state.locateToken;
    setLocatingUI(true);
    try {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (token !== state.locateToken) return;
          handleLocationSuccess(position, { auto });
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
    // A request is already in flight; its success handler will center the map.
    if (state.locating) return;
    const now = Date.now();
    const recent = !force && Boolean(
      state.userLatLng &&
      state.lastLocationAt &&
      now - state.lastLocationAt < 1500
    );
    if (recent) {
      // The panel may have just opened (or finished sliding in): bring the
      // fresh position into the visible map area without a redundant GPS call.
      state.followUserLocation = !isDriverSession();
      focusUserLocation(state.userLatLng, true);
      return;
    }
    // Always request a fresh real-time fix (including after login and whenever
    // the account panel is opened), never just re-use a cached position.
    locateUser({ auto: true });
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

    // Auto-location after sign-in/deep-link and explicit locate clicks both
    // center on the user's fresh fix. focusUserLocation ends the initial
    // overview lock; the camera is still constrained to Philippine bounds.
    state.followUserLocation = !isDriverSession();
    focusUserLocation(latlng, true);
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
    const bounds = geo.latLngBounds([south, west], [north, east]);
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
          paddingTopLeft: geo.point(36, 98),
          paddingBottomRight: geo.point(48, 54),
          maxZoom: area.maxZoom,
          animate: false
        });
        openPopup();
        return;
      }
      map.fitBounds(area.bounds, {
        paddingTopLeft: geo.point(36, 98),
        paddingBottomRight: geo.point(48, 54),
        maxZoom: area.maxZoom,
        animate: true,
        duration: 0.65
      });
      map.once('moveend', finish);
      fallbackTimer = window.setTimeout(openPopup, 950);
      return;
    }

    const targetZoom = zoomForPoint(point);
    const target = geo.latLng(point.lat, point.lng);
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
    const marker = geo.marker([point.lat, point.lng], {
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
     Route calculation (Google Routes) + summary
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
      routeMarkers[name] = geo.marker(latlng, {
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
    const casing = geo.polyline(latlngs, {
      color: '#ffffff',
      weight: 9,
      opacity: 0.96,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    });
    const line = geo.polyline(latlngs, {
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
    const bounds = geo.latLngBounds(latlngs);
    bounds.extend([origin.lat, origin.lng]);
    bounds.extend([destination.lat, destination.lng]);
    if (!bounds.isValid()) return;

    const size = map.getSize();
    const isMobile = window.matchMedia('(max-width: 760px)').matches;
    let topLeft;
    let bottomRight;

    if (isMobile) {
      const panelHeight = els.panel.getBoundingClientRect().height;
      topLeft = geo.point(26, 96);
      bottomRight = geo.point(26, Math.ceil(panelHeight + 30));
    } else {
      const panelRight = els.panel.getBoundingClientRect().right;
      topLeft = geo.point(Math.ceil(panelRight + 34), 96);
      bottomRight = geo.point(54, 58);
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

  function withAbort(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(promise).then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  }

  function routeErrorMessage(error) {
    const raw = String((error && (error.message || error.name)) || '');
    if (/(PERMISSION_DENIED|REQUEST_DENIED|UNAUTHENTICATED|API_KEY|not authorized)/i.test(raw)) {
      return 'Directions are not available right now. Check that the Google Routes API is enabled for this site.';
    }
    if (/(ZERO_RESULTS|NOT_FOUND|no route)/i.test(raw)) {
      return 'No drivable route connects these two points. Try a different starting point or destination.';
    }
    if (/(RESOURCE_EXHAUSTED|OVER_QUERY_LIMIT|QUOTA|rate limit)/i.test(raw)) {
      return 'The routing service is busy right now. Wait a moment and try again.';
    }
    if (/(INVALID_ARGUMENT|INVALID_REQUEST)/i.test(raw)) {
      return 'The route request could not be understood. Try different starting and destination points.';
    }
    return 'The route could not be calculated. Please try again.';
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

    const straightDistance = geo.latLng(origin.lat, origin.lng).distanceTo(geo.latLng(destination.lat, destination.lng));
    if (straightDistance < 8) {
      state.route.controller = null;
      state.route.status = 'error';
      state.route.error = 'Your starting point and destination are basically the same place. Choose a different point.';
      renderRouteState();
      return;
    }

    try {
      if (!window.google || !window.google.maps || typeof window.google.maps.importLibrary !== 'function') {
        throw Object.assign(new Error('Routes library unavailable'), {
          userMessage: 'Directions are currently unavailable. Reload the page and try again.'
        });
      }

      let routesLibrary;
      try {
        routesLibrary = await withAbort(window.google.maps.importLibrary('routes'), controller.signal);
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        throw Object.assign(new Error('Routes library unavailable'), {
          userMessage: 'Directions are currently unavailable. Reload the page and try again.'
        });
      }
      const Route = routesLibrary && routesLibrary.Route;
      if (!Route || typeof Route.computeRoutes !== 'function') {
        throw Object.assign(new Error('Route class unavailable'), {
          userMessage: 'Directions are currently unavailable. Reload the page and try again.'
        });
      }

      let routesResponse;
      try {
        routesResponse = await withAbort(
          Route.computeRoutes({
            origin: { lat: Number(origin.lat), lng: Number(origin.lng) },
            destination: { lat: Number(destination.lat), lng: Number(destination.lng) },
            travelMode: 'DRIVING',
            region: 'PH',
            fields: ['path', 'distanceMeters', 'durationMillis']
          }),
          controller.signal
        );
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        throw Object.assign(new Error(error && error.message ? error.message : 'Route request failed'), {
          userMessage: routeErrorMessage(error)
        });
      }

      if (requestId !== state.route.requestId || state.route.controller !== controller) return;

      const route = routesResponse && Array.isArray(routesResponse.routes) ? routesResponse.routes[0] : null;
      if (!route) {
        throw Object.assign(new Error('No route returned'), {
          userMessage: 'No drivable route connects these two points. Try a different starting point or destination.'
        });
      }

      const distanceValue = Number(route.distanceMeters);
      const durationMillis = Number(route.durationMillis);
      if (!Number.isFinite(distanceValue) || !Number.isFinite(durationMillis) || durationMillis < 0) {
        throw Object.assign(new Error('Incomplete route metrics'), {
          userMessage: 'The routing service returned an incomplete route. Please try again.'
        });
      }
      const durationValue = durationMillis / 1000;

      const latlngs = [];
      const pushPoint = (point) => {
        if (!point) return;
        const lat = typeof point.lat === 'function' ? point.lat() : Number(point.lat);
        const lng = typeof point.lng === 'function' ? point.lng() : Number(point.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const previous = latlngs[latlngs.length - 1];
        if (previous && previous[0] === lat && previous[1] === lng) return;
        latlngs.push([lat, lng]);
      };
      if (Array.isArray(route.path)) route.path.forEach(pushPoint);

      if (!latlngs.length) {
        throw Object.assign(new Error('Incomplete route geometry'), {
          userMessage: 'The routing service returned an incomplete route. Please try again.'
        });
      }

      if (requestId !== state.route.requestId || state.route.controller !== controller) return;

      state.route.controller = null;
      state.route.status = 'success';
      state.route.data = { distance: distanceValue, duration: durationValue, latlngs };
      drawRouteLine(latlngs);
      fitRouteBounds(latlngs, origin, destination);
      renderRouteState();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (requestId !== state.route.requestId || state.route.controller !== controller) return;
      state.route.controller = null;
      state.route.status = 'error';
      state.route.data = null;
      state.route.error = (error && error.userMessage) || routeErrorMessage(error);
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
        '<a href="https://www.google.com/maps" target="_blank" rel="noopener noreferrer">Google Maps</a> Directions. ' +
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
    return geo.latLng(lat, lng);
  }

  // Small bridge for assets/js/tracking.js (live buses, driver dashboard, account chip).
  window.WaypointMapBridge = {
    map,
    geo,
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
    initMapCameraControls();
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

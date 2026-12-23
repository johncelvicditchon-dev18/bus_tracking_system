/* ==========================================================================
   Waypoint backend adapter
   Uses the bundled Node API (server.js) when it is reachable, otherwise
   falls back to a browser-local store (localStorage + BroadcastChannel) so
   the static page still works on any file server or when opened via file://.
   ========================================================================== */

(() => {
  'use strict';

  const API_BASE = 'api';
  const LOCAL_USERS_KEY = 'waypoint.users.v1';
  const LOCAL_BUSES_KEY = 'waypoint.buses.v1';
  const LOCAL_SESSION_KEY = 'waypoint.session.v1';
  const CHANNEL_NAME = 'waypoint-buses';
  const BUS_STALE_MS = 120000; // same threshold as server.js
  const EMAIL_RE = /^[a-z0-9._%+-]+@gmail\.com$/i;
  const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;

  let mode = null;
  let initPromise = null;
  let channel = null;
  const localListeners = new Set();
  let localStorageBound = false;

  function makeError(message, status, code) {
    const error = new Error(message);
    error.status = status;
    error.code = code || 'ERROR';
    return error;
  }

  /* ------------------------------------------------------------------------
     Shared validators (mirror server.js)
     ------------------------------------------------------------------------ */

  function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizePlate(value) {
    return String(value || '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, ' ');
  }

  function validateEmail(value) {
    const email = normalizeEmail(value);
    if (!email || !EMAIL_RE.test(email)) {
      throw makeError('Enter a valid Gmail address ending in @gmail.com.', 400, 'INVALID_EMAIL');
    }
    return email;
  }

  function validatePassword(value, { strict = true } = {}) {
    const password = String(value || '');
    if (!password) throw makeError('Enter your password.', 400, 'INVALID_PASSWORD');
    if (strict && !PASSWORD_RE.test(password)) {
      throw makeError('Password must be at least 8 characters and include a letter and a number.', 400, 'INVALID_PASSWORD');
    }
    return password;
  }

  function validateName(value) {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 60) {
      throw makeError('Please enter your full name (2–60 characters).', 400, 'INVALID_NAME');
    }
    return name;
  }

  function validateRole(value) {
    if (value !== 'driver' && value !== 'passenger') {
      throw makeError('Choose whether you are signing up as a passenger or a bus driver.', 400, 'INVALID_ROLE');
    }
    return value;
  }

  function validatePlateNumber(value) {
    const plate = normalizePlate(value);
    if (!/^[A-Z0-9][A-Z0-9 -]{2,13}[A-Z0-9]$/.test(plate) || (plate.match(/[A-Z0-9]/g) || []).length < 3) {
      throw makeError('Enter a valid bus plate number (4–15 characters: letters, numbers, spaces or hyphens).', 400, 'INVALID_PLATE');
    }
    return plate;
  }

  function cleanLocation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw makeError('A valid GPS location is required.', 400, 'INVALID_LOCATION');
    }
    const accuracy = Number(raw.accuracy);
    const speed = raw.speed === null || raw.speed === undefined || raw.speed === '' ? NaN : Number(raw.speed);
    const heading = raw.heading === null || raw.heading === undefined || raw.heading === '' ? NaN : Number(raw.heading);
    return {
      lat,
      lng,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 100000 ? accuracy : null,
      speed: Number.isFinite(speed) && speed >= 0 && speed <= 120 ? speed : null,
      heading: Number.isFinite(heading) && heading >= 0 && heading <= 360 ? heading : null
    };
  }

  /* ------------------------------------------------------------------------
     Server mode
     ------------------------------------------------------------------------ */

  async function request(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        cache: 'no-store'
      });
    } catch (error) {
      throw makeError('Could not reach the tracking server. Check your connection and try again.', 0, 'NETWORK');
    }
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      throw makeError(
        (data && data.error) || `The server rejected the request (${response.status}).`,
        response.status,
        data && data.code
      );
    }
    return data;
  }

  const server = {
    async me() {
      try {
        const data = await request('/auth/me');
        return data.user || null;
      } catch (error) {
        if (error.status === 401) return null;
        return null;
      }
    },
    async signup(payload) {
      const data = await request('/auth/signup', { method: 'POST', body: payload });
      return data.user;
    },
    async login(payload) {
      const data = await request('/auth/login', { method: 'POST', body: payload });
      return data.user;
    },
    async logout() {
      try {
        await request('/auth/logout', { method: 'POST', body: {} });
      } catch (error) {
        // Signing out locally still succeeds if the server is unreachable.
      }
    },
    async setBusPlate(plateNumber) {
      const data = await request('/driver/bus', { method: 'POST', body: { plateNumber } });
      return data.user;
    },
    async setTravel(active, location) {
      const data = await request('/driver/travel', {
        method: 'POST',
        body: { active: Boolean(active), ...(location || {}) }
      });
      return data.user;
    },
    async sendLocation(location) {
      await request('/driver/location', { method: 'POST', body: location });
    },
    async getBuses() {
      const data = await request('/buses');
      return Array.isArray(data.buses) ? data.buses : [];
    },
    subscribeBuses(callback) {
      if (typeof EventSource !== 'function') return () => {};
      let source;
      try {
        source = new EventSource(`${API_BASE}/events`);
      } catch (error) {
        return () => {};
      }
      source.addEventListener('buses', (event) => {
        try {
          const data = JSON.parse(event.data);
          if (Array.isArray(data)) callback(data);
        } catch (error) {
          // Ignore malformed events; the polling fallback keeps the list fresh.
        }
      });
      return () => {
        try {
          source.close();
        } catch (error) {
          // ignore
        }
      };
    }
  };

  /* ------------------------------------------------------------------------
     Local mode (browser storage, shared across tabs on the same browser)
     ------------------------------------------------------------------------ */

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (error) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  function randomId(prefix) {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return `${prefix}_${window.crypto.randomUUID()}`;
      }
      if (window.crypto && window.crypto.getRandomValues) {
        const bytes = new Uint8Array(12);
        window.crypto.getRandomValues(bytes);
        return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
      }
    } catch (error) {
      // fall through
    }
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }

  function randomSalt() {
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (error) {
      // fall through
    }
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  }

  async function hashPassword(password, salt) {
    const text = `${salt}:${password}`;
    if (window.crypto && window.crypto.subtle && window.TextEncoder) {
      try {
        const buffer = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return `sha256:${Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      } catch (error) {
        // Fall through to the lightweight local hash below.
      }
    }
    // Local demo fallback for contexts without Web Crypto.
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return `fnv:${hash.toString(16).padStart(8, '0')}`;
  }

  function publicUser(user) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      busPlateNumber: user.busPlateNumber || null,
      travelActive: Boolean(user.travelActive)
    };
  }

  function readUsers() {
    const users = readJson(LOCAL_USERS_KEY, []);
    return Array.isArray(users) ? users : [];
  }

  function writeUsers(users) {
    writeJson(LOCAL_USERS_KEY, users);
  }

  function currentLocalUser() {
    let session;
    try {
      session = JSON.parse(window.sessionStorage.getItem(LOCAL_SESSION_KEY) || 'null');
    } catch (error) {
      session = null;
    }
    if (!session || !session.userId) return null;
    return readUsers().find((user) => user.id === session.userId) || null;
  }

  function setLocalSession(userId) {
    try {
      if (userId) window.sessionStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify({ userId }));
      else window.sessionStorage.removeItem(LOCAL_SESSION_KEY);
    } catch (error) {
      // sessionStorage may be unavailable in locked-down browsers.
    }
  }

  function localBusesFresh() {
    const stored = readJson(LOCAL_BUSES_KEY, {});
    const buses = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    const now = Date.now();
    let changed = false;
    Object.values(buses).forEach((bus) => {
      if (bus && bus.active && (!Number.isFinite(bus.updatedAt) || now - bus.updatedAt > BUS_STALE_MS)) {
        bus.active = false;
        changed = true;
        const users = readUsers();
        const owner = users.find((user) => user.id === bus.id);
        if (owner && owner.travelActive) {
          owner.travelActive = false;
          writeUsers(users);
        }
      }
    });
    if (changed) writeJson(LOCAL_BUSES_KEY, buses);
    return buses;
  }

  function publicBus(bus) {
    return {
      id: bus.id,
      driverName: bus.driverName,
      plateNumber: bus.plateNumber,
      lat: Number.isFinite(bus.lat) ? bus.lat : null,
      lng: Number.isFinite(bus.lng) ? bus.lng : null,
      accuracy: Number.isFinite(bus.accuracy) ? bus.accuracy : null,
      speed: Number.isFinite(bus.speed) ? bus.speed : null,
      heading: Number.isFinite(bus.heading) ? bus.heading : null,
      updatedAt: Number(bus.updatedAt) || 0,
      startedAt: Number(bus.startedAt) || Number(bus.updatedAt) || 0,
      active: Boolean(bus.active)
    };
  }

  function activeLocalBuses() {
    return Object.values(localBusesFresh())
      .filter((bus) => bus && bus.active)
      .map(publicBus)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function pushLocalBuses() {
    const buses = activeLocalBuses();
    if (channel) {
      try {
        channel.postMessage({ type: 'buses', at: Date.now() });
      } catch (error) {
        // ignore
      }
    }
    localListeners.forEach((callback) => {
      try {
        callback(buses);
      } catch (error) {
        // ignore listener errors
      }
    });
  }

  function saveLocalBuses(buses) {
    writeJson(LOCAL_BUSES_KEY, buses);
    pushLocalBuses();
  }

  function initLocal() {
    if (!channel && typeof BroadcastChannel === 'function') {
      try {
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.addEventListener('message', (event) => {
          if (!event.data || event.data.type === 'buses') pushLocalBuses();
        });
      } catch (error) {
        channel = null;
      }
    }
    if (!localStorageBound) {
      localStorageBound = true;
      window.addEventListener('storage', (event) => {
        if (event.key === LOCAL_BUSES_KEY) pushLocalBuses();
      });
    }
  }

  const local = {
    async me() {
      const user = currentLocalUser();
      return user ? publicUser(user) : null;
    },
    async signup(payload) {
      const name = validateName(payload && payload.name);
      const email = validateEmail(payload && payload.email);
      const password = validatePassword(payload && payload.password, { strict: true });
      const role = validateRole(payload && payload.role);
      const users = readUsers();
      if (users.some((user) => user.email === email)) {
        throw makeError('An account with this Gmail address already exists. Try signing in instead.', 409, 'EMAIL_TAKEN');
      }
      const salt = randomSalt();
      const user = {
        id: randomId('u'),
        name,
        email,
        role,
        passwordHash: await hashPassword(password, salt),
        salt,
        busPlateNumber: null,
        travelActive: false,
        createdAt: Date.now()
      };
      users.push(user);
      writeUsers(users);
      setLocalSession(user.id);
      return publicUser(user);
    },
    async login(payload) {
      const email = validateEmail(payload && payload.email);
      const password = String((payload && payload.password) || '');
      const user = readUsers().find((item) => item.email === email);
      if (!user || !password) {
        throw makeError('Incorrect Gmail address or password.', 401, 'INVALID_CREDENTIALS');
      }
      const hash = await hashPassword(password, user.salt || '');
      if (hash !== user.passwordHash) {
        throw makeError('Incorrect Gmail address or password.', 401, 'INVALID_CREDENTIALS');
      }
      setLocalSession(user.id);
      return publicUser(user);
    },
    async logout() {
      const user = currentLocalUser();
      if (user && user.role === 'driver' && user.travelActive) {
        user.travelActive = false;
        writeUsers(readUsers().map((item) => (item.id === user.id ? user : item)));
        const buses = localBusesFresh();
        if (buses[user.id]) {
          buses[user.id].active = false;
          buses[user.id].updatedAt = Date.now();
          saveLocalBuses(buses);
        }
      }
      setLocalSession(null);
    },
    async setBusPlate(plateNumber) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'driver') throw makeError('Only bus driver accounts can do this.', 403, 'FORBIDDEN');
      if (user.travelActive) {
        throw makeError('End your current travel before changing the bus plate number.', 409, 'TRAVEL_ACTIVE');
      }
      const plate = validatePlateNumber(plateNumber);
      const users = readUsers();
      if (users.some((item) => item.role === 'driver' && item.id !== user.id && item.busPlateNumber === plate)) {
        throw makeError('That bus plate number is already registered to another driver.', 409, 'PLATE_TAKEN');
      }
      const stored = users.find((item) => item.id === user.id);
      stored.busPlateNumber = plate;
      writeUsers(users);
      return publicUser(stored);
    },
    async setTravel(active, location) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'driver') throw makeError('Only bus driver accounts can do this.', 403, 'FORBIDDEN');
      const users = readUsers();
      const stored = users.find((item) => item.id === user.id);
      const buses = localBusesFresh();
      const now = Date.now();
      if (active) {
        if (!stored.busPlateNumber) {
          throw makeError('Set your bus plate number before starting travel.', 409, 'PLATE_REQUIRED');
        }
        const fix = cleanLocation(location);
        if (!fix) throw makeError('A valid GPS location is required to start travel.', 400, 'INVALID_LOCATION');
        stored.travelActive = true;
        buses[stored.id] = {
          id: stored.id,
          driverName: stored.name,
          plateNumber: stored.busPlateNumber,
          active: true,
          lat: fix.lat,
          lng: fix.lng,
          accuracy: fix.accuracy,
          speed: fix.speed,
          heading: fix.heading,
          updatedAt: now,
          startedAt: now
        };
      } else {
        stored.travelActive = false;
        if (buses[stored.id]) {
          buses[stored.id].active = false;
          buses[stored.id].updatedAt = now;
        }
      }
      writeUsers(users);
      saveLocalBuses(buses);
      return publicUser(stored);
    },
    async sendLocation(location) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'driver') throw makeError('Only bus driver accounts can do this.', 403, 'FORBIDDEN');
      if (!user.travelActive) throw makeError('Start travel before sharing your location.', 409, 'NOT_TRAVELING');
      const fix = cleanLocation(location);
      const buses = localBusesFresh();
      const bus = buses[user.id];
      if (!bus || !bus.active) throw makeError('Start travel before sharing your location.', 409, 'NOT_TRAVELING');
      bus.lat = fix.lat;
      bus.lng = fix.lng;
      bus.accuracy = fix.accuracy;
      bus.speed = fix.speed;
      bus.heading = fix.heading;
      bus.updatedAt = Date.now();
      saveLocalBuses(buses);
    },
    async getBuses() {
      return activeLocalBuses();
    },
    subscribeBuses(callback) {
      initLocal();
      localListeners.add(callback);
      return () => localListeners.delete(callback);
    }
  };

  /* ------------------------------------------------------------------------
     Public adapter
     ------------------------------------------------------------------------ */

  async function detectMode() {
    if (mode) return mode;
    if (window.location.protocol === 'file:') {
      mode = 'local';
      initLocal();
      return mode;
    }
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1800);
      const response = await fetch(`${API_BASE}/health`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal
      });
      window.clearTimeout(timer);
      if (response.ok) {
        const data = await response.json();
        if (data && data.service === 'waypoint-api') {
          mode = 'server';
          return mode;
        }
      }
    } catch (error) {
      // Not running under server.js — use the local browser store.
    }
    mode = 'local';
    initLocal();
    return mode;
  }

  function active() {
    return mode === 'server' ? server : local;
  }

  window.WaypointBackend = {
    init() {
      if (!initPromise) initPromise = detectMode();
      return initPromise;
    },
    getMode() {
      return mode;
    },
    me: (...args) => active().me(...args),
    signup: (...args) => active().signup(...args),
    login: (...args) => active().login(...args),
    logout: (...args) => active().logout(...args),
    setBusPlate: (...args) => active().setBusPlate(...args),
    setTravel: (...args) => active().setTravel(...args),
    sendLocation: (...args) => active().sendLocation(...args),
    getBuses: (...args) => active().getBuses(...args),
    subscribeBuses: (...args) => active().subscribeBuses(...args),
    normalizeEmail,
    normalizePlate
  };
})();

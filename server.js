/* ==========================================================================
   Waypoint Maps + live bus tracking server
   Zero-dependency Node.js server (built-in modules only):
     - serves the static map/login/signup files
     - Gmail + password accounts (scrypt hashes, HttpOnly session cookie)
     - bus driver profile setup (bus plate number) and travel start/stop
     - live GPS location intake and Server-Sent Events stream for passengers
   Run:  node server.js   (optionally PORT=3000 HOST=0.0.0.0)
   ========================================================================== */

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'wp_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BUS_STALE_MS = 120000;
const MAX_BODY_BYTES = 32768;
const AGENCY_BODY_BYTES = 1024 * 1024;
const MAX_AGENCY_NAME_LENGTH = 100;
const MAX_AGENCY_LOGO_BYTES = 600 * 1024;
const AGENCY_LOGO_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const GMAIL_RE = /^[a-z0-9._%+-]+@gmail\.com$/i;
const PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,128}$/;
const PASSWORD_MESSAGE = 'Password must contain at least 8 characters, including uppercase, lowercase, a number, and a special character.';
const SSE_CLIENTS = new Set();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

/* --------------------------------------------------------------------------
   Database (JSON file)
   -------------------------------------------------------------------------- */

function emptyDb() {
  return { users: [], sessions: {}, buses: {} };
}

function loadDb() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyDb();
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
      buses: parsed.buses && typeof parsed.buses === 'object' ? parsed.buses : {}
    };
  } catch (error) {
    return emptyDb();
  }
}

let db = loadDb();

function saveDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${DB_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_FILE);
  } catch (error) {
    console.error('[waypoint] Could not save data file:', error.message);
  }
}

/* --------------------------------------------------------------------------
   Helpers
   -------------------------------------------------------------------------- */

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || 'ERROR';
  }
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizePlate(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

function validateName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
  if (name.length < 2 || name.length > 60) {
    throw new HttpError(400, 'Please enter your full name (2–60 characters).', 'INVALID_NAME');
  }
  return name;
}

function validateEmail(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > 254 || !GMAIL_RE.test(email)) {
    throw new HttpError(400, 'Enter a valid Gmail address ending in @gmail.com.', 'INVALID_EMAIL');
  }
  return email;
}

function validatePassword(value) {
  const password = String(value || '');
  if (!PASSWORD_RE.test(password)) {
    throw new HttpError(400, PASSWORD_MESSAGE, 'INVALID_PASSWORD');
  }
  return password;
}

function validateRole(value) {
  if (value !== 'driver' && value !== 'passenger' && value !== 'admin') {
    throw new HttpError(400, 'Choose whether you are signing up as a passenger, a bus driver, or an administrator.', 'INVALID_ROLE');
  }
  return value;
}

function validateAgencyName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > MAX_AGENCY_NAME_LENGTH) {
    throw new HttpError(400, `Transportation agency name must be 2-${MAX_AGENCY_NAME_LENGTH} characters.`, 'INVALID_AGENCY_NAME');
  }
  return name;
}

function validateAgencyLogo(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Upload a PNG, JPG, or WebP agency logo.', 'INVALID_AGENCY_LOGO');
  }
  const match = AGENCY_LOGO_RE.exec(value);
  if (!match) {
    throw new HttpError(400, 'Upload a PNG, JPG, or WebP agency logo.', 'INVALID_AGENCY_LOGO');
  }
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > MAX_AGENCY_LOGO_BYTES) {
    throw new HttpError(400, 'Agency logo must be 600 KB or smaller.', 'INVALID_AGENCY_LOGO');
  }
  return value;
}

function validatePlateNumber(value) {
  const plate = normalizePlate(value);
  if (!/^[A-Z0-9][A-Z0-9 -]{2,13}[A-Z0-9]$/.test(plate) || (plate.match(/[A-Z0-9]/g) || []).length < 3) {
    throw new HttpError(400, 'Enter a valid bus plate number (4–15 characters: letters, numbers, spaces or hyphens).', 'INVALID_PLATE');
  }
  return plate;
}

function cleanLocation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new HttpError(400, 'A valid GPS location is required.', 'INVALID_LOCATION');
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

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password, user) {
  try {
    const expected = Buffer.from(String(user.passwordHash || ''), 'hex');
    const actual = crypto.scryptSync(password, String(user.salt || ''), expected.length || 64);
    return expected.length > 0 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (error) {
    return false;
  }
}

function normalizeAgencyApprovalStatus(value) {
  return value === 'pending' || value === 'approved' || value === 'rejected' ? value : 'none';
}

function adminAgencyId(admin) {
  if (!admin || admin.role !== 'admin') return null;
  return admin.agencyId || admin.id || null;
}

function normalizeAdminAgencyChoice(value) {
  const id = String(value || '').trim();
  if (!id || id.toLowerCase() === 'new') return null;
  return id;
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    busPlateNumber: user.busPlateNumber || null,
    travelActive: Boolean(user.travelActive),
    agencyId: user.role === 'driver'
      ? (user.agencyId || null)
      : (user.role === 'admin' ? (user.agencyId || (user.agencyName ? user.id : null)) : null),
    agencyName: user.agencyName || null,
    agencyLogo: user.agencyLogo || null,
    agencyApprovalStatus: user.role === 'driver' ? normalizeAgencyApprovalStatus(user.agencyApprovalStatus) : 'none',
    agencyRequestedAt: user.role === 'driver' && Number.isFinite(Number(user.agencyRequestedAt)) && Number(user.agencyRequestedAt) > 0 ? Number(user.agencyRequestedAt) : null,
    agencyReviewedAt: user.role === 'driver' && Number.isFinite(Number(user.agencyReviewedAt)) && Number(user.agencyReviewedAt) > 0 ? Number(user.agencyReviewedAt) : null
  };
}

function publicAgency(admin) {
  return {
    id: adminAgencyId(admin),
    agencyName: admin.agencyName,
    agencyLogo: admin.agencyLogo || null
  };
}

function agencyDirectory() {
  const byId = new Map();
  db.users.forEach((item) => {
    if (!item || item.role !== 'admin' || !item.agencyName) return;
    const id = adminAgencyId(item);
    if (!id) return;
    const existing = byId.get(id);
    if (!existing || item.id === id) byId.set(id, publicAgency(item));
  });
  return Array.from(byId.values()).sort((a, b) => a.agencyName.localeCompare(b.agencyName));
}

function findAgency(agencyId) {
  const id = String(agencyId || '').trim();
  if (!id) return null;
  return agencyDirectory().find((agency) => agency.id === id) || null;
}

function publicDriverApplication(driver) {
  return {
    id: driver.id,
    name: driver.name,
    email: driver.email,
    busPlateNumber: driver.busPlateNumber || null,
    travelActive: Boolean(driver.travelActive),
    agencyId: driver.agencyId || null,
    agencyName: driver.agencyName || null,
    agencyApprovalStatus: normalizeAgencyApprovalStatus(driver.agencyApprovalStatus),
    agencyRequestedAt: Number.isFinite(Number(driver.agencyRequestedAt)) && Number(driver.agencyRequestedAt) > 0 ? Number(driver.agencyRequestedAt) : null,
    agencyReviewedAt: Number.isFinite(Number(driver.agencyReviewedAt)) && Number(driver.agencyReviewedAt) > 0 ? Number(driver.agencyReviewedAt) : null,
    updatedAt: Number(driver.updatedAt) || Number(driver.createdAt) || 0
  };
}

function publicAdminMember(user, agencyId) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isOwner: user.id === agencyId,
    agencyId: user.agencyId || null,
    agencyApprovalStatus: normalizeAgencyApprovalStatus(user.agencyApprovalStatus),
    agencyRequestedAt: Number.isFinite(Number(user.agencyRequestedAt)) && Number(user.agencyRequestedAt) > 0 ? Number(user.agencyRequestedAt) : null,
    agencyReviewedAt: Number.isFinite(Number(user.agencyReviewedAt)) && Number(user.agencyReviewedAt) > 0 ? Number(user.agencyReviewedAt) : null,
    updatedAt: Number(user.updatedAt) || Number(user.createdAt) || 0
  };
}

function linkedAgencyForDriver(driver) {
  if (!driver || driver.role !== 'driver' || !driver.agencyId) return null;
  const agency = findAgency(driver.agencyId);
  if (!agency) return null;
  return db.users.find((item) => item.id === driver.agencyId && item.role === 'admin' && item.agencyName) || agency;
}

function assertDriverApprovedForTravel(driver) {
  if (!driver || !driver.agencyId || normalizeAgencyApprovalStatus(driver.agencyApprovalStatus) === 'none') {
    throw new HttpError(409, 'Select a transportation agency and wait for approval before switching ON TRAVEL.', 'AGENCY_REQUIRED');
  }
  const agency = linkedAgencyForDriver(driver);
  if (!agency) {
    throw new HttpError(409, 'Your selected transportation agency is no longer available. Choose another agency and wait for approval.', 'AGENCY_UNAVAILABLE');
  }
  const status = normalizeAgencyApprovalStatus(driver.agencyApprovalStatus);
  if (status === 'pending') {
    throw new HttpError(409, `${agency.agencyName} has not approved your driver request yet. ON TRAVEL stays locked until your agency approves you.`, 'AGENCY_PENDING');
  }
  if (status === 'rejected') {
    throw new HttpError(409, `${agency.agencyName} rejected your driver request. Choose another agency or request approval again.`, 'AGENCY_REJECTED');
  }
  return agency;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  header.split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index < 0) return;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(value);
      } catch (error) {
        cookies[key] = value;
      }
    }
  });
  return cookies;
}

function sessionCookie(token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (process.env.COOKIE_SECURE === '1') parts.push('Secure');
  return parts.join('; ');
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  // Opportunistically drop expired sessions.
  Object.entries(db.sessions).forEach(([key, session]) => {
    if (!session || session.expiresAt <= now) delete db.sessions[key];
  });
  db.sessions[token] = { userId, createdAt: now, expiresAt: now + SESSION_TTL_MS };
  saveDb();
  return token;
}

function userFromRequest(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const session = db.sessions[token];
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    delete db.sessions[token];
    saveDb();
    return null;
  }
  const user = db.users.find((item) => item.id === session.userId);
  if (!user) return null;
  return { user, token };
}

function requireUser(req) {
  const auth = userFromRequest(req);
  if (!auth) throw new HttpError(401, 'Please sign in to continue.', 'UNAUTHENTICATED');
  return auth.user;
}

function requireDriver(req) {
  const user = requireUser(req);
  if (user.role !== 'driver') throw new HttpError(403, 'Only bus driver accounts can do this.', 'FORBIDDEN');
  return user;
}

function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'Only administrator accounts can do this.', 'FORBIDDEN');
  return user;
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

function pruneStaleBuses() {
  const now = Date.now();
  let changed = false;
  Object.values(db.buses).forEach((bus) => {
    if (bus && bus.active && (!Number.isFinite(bus.updatedAt) || now - bus.updatedAt > BUS_STALE_MS)) {
      bus.active = false;
      changed = true;
      const owner = db.users.find((user) => user.id === bus.id);
      if (owner && owner.travelActive) {
        owner.travelActive = false;
        changed = true;
      }
    }
  });
  if (changed) saveDb();
  return changed;
}

function listActiveBuses() {
  pruneStaleBuses();
  return Object.values(db.buses)
    .filter((bus) => bus && bus.active)
    .map(publicBus)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limitBytes) {
        done = true;
        reject(new HttpError(413, 'Request body is too large.', 'BODY_TOO_LARGE'));
        req.resume();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
        resolve(parsed);
      } catch (error) {
        reject(new HttpError(400, 'Invalid request body.', 'INVALID_BODY'));
      }
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

/* --------------------------------------------------------------------------
   Server-Sent Events for live buses
   -------------------------------------------------------------------------- */

function writeSse(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch (error) {
    SSE_CLIENTS.delete(res);
  }
}

function broadcastBuses() {
  if (!SSE_CLIENTS.size) return;
  const buses = listActiveBuses();
  SSE_CLIENTS.forEach((res) => writeSse(res, 'buses', buses));
}

function handleSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff'
  });
  res.write('retry: 3000\n\n');
  SSE_CLIENTS.add(res);
  writeSse(res, 'buses', listActiveBuses());
  req.on('close', () => {
    SSE_CLIENTS.delete(res);
  });
  req.on('error', () => {
    SSE_CLIENTS.delete(res);
  });
}

setInterval(() => {
  if (!SSE_CLIENTS.size) return;
  if (pruneStaleBuses()) broadcastBuses();
  SSE_CLIENTS.forEach((res) => {
    try {
      res.write(': ping\n\n');
    } catch (error) {
      SSE_CLIENTS.delete(res);
    }
  });
}, 20000).unref();

/* --------------------------------------------------------------------------
   API routes
   -------------------------------------------------------------------------- */

async function handleApi(req, res, pathname) {
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'waypoint-api', time: Date.now() });
  }

  if (method === 'GET' && pathname === '/api/events') {
    return handleSse(req, res);
  }

  if (method === 'POST' && pathname === '/api/auth/signup') {
    const body = await readJsonBody(req);
    const name = validateName(body.name);
    const email = validateEmail(body.email);
    const password = validatePassword(body.password);
    const role = validateRole(body.role);
    if (db.users.some((user) => user.email === email)) {
      throw new HttpError(409, 'An account with this Gmail address already exists. Try signing in instead.', 'EMAIL_TAKEN');
    }
    let chosenAgency = null;
    if (role === 'admin') {
      const requestedAgencyId = normalizeAdminAgencyChoice(body.agencyId);
      if (requestedAgencyId) {
        chosenAgency = findAgency(requestedAgencyId);
        if (!chosenAgency) {
          throw new HttpError(404, 'That transportation agency is no longer available. Choose NEW AGENCY to create one.', 'AGENCY_NOT_FOUND');
        }
      }
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
      id: `u_${crypto.randomUUID()}`,
      name,
      email,
      role,
      passwordHash: hashPassword(password, salt),
      salt,
      busPlateNumber: null,
      travelActive: false,
      agencyId: chosenAgency ? chosenAgency.id : null,
      agencyName: chosenAgency ? chosenAgency.agencyName : null,
      agencyLogo: chosenAgency ? chosenAgency.agencyLogo || null : null,
      agencyApprovalStatus: chosenAgency ? 'pending' : 'none',
      agencyRequestedAt: chosenAgency ? Date.now() : null,
      agencyReviewedAt: null,
      createdAt: Date.now()
    };
    db.users.push(user);
    saveDb();
    const token = createSession(user.id);
    return sendJson(res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000)) });
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const user = db.users.find((item) => item.email === email);
    if (!user || !password || !verifyPassword(password, user)) {
      throw new HttpError(401, 'Incorrect Gmail address or password.', 'INVALID_CREDENTIALS');
    }
    const token = createSession(user.id);
    return sendJson(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000)) });
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const token = parseCookies(req)[SESSION_COOKIE];
    const auth = userFromRequest(req);
    if (auth) {
      const user = auth.user;
      if (user.role === 'driver' && user.travelActive) {
        user.travelActive = false;
        const bus = db.buses[user.id];
        if (bus) {
          bus.active = false;
          bus.updatedAt = Date.now();
        }
        broadcastBuses();
      }
    }
    if (token) delete db.sessions[token];
    saveDb();
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const user = requireUser(req);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/profile') {
    const user = requireUser(req);
    const body = await readJsonBody(req);
    const name = validateName(body.name);
    user.name = name;
    user.updatedAt = Date.now();
    let liveBusChanged = false;
    if (user.role === 'driver') {
      const bus = db.buses[user.id];
      if (bus) {
        bus.driverName = name;
        if (bus.active) liveBusChanged = true;
      }
    }
    saveDb();
    if (liveBusChanged) broadcastBuses();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/profile/password') {
    const user = requireUser(req);
    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword || '');
    if (!currentPassword || !verifyPassword(currentPassword, user)) {
      throw new HttpError(401, 'Your current password is incorrect.', 'INVALID_CREDENTIALS');
    }
    const newPassword = validatePassword(body.newPassword);
    const salt = crypto.randomBytes(16).toString('hex');
    user.salt = salt;
    user.passwordHash = hashPassword(newPassword, salt);
    user.updatedAt = Date.now();
    saveDb();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/admin/agency') {
    const user = requireAdmin(req);
    const body = await readJsonBody(req, AGENCY_BODY_BYTES);
    const agencyName = validateAgencyName(body.agencyName);
    const agencyLogo = validateAgencyLogo(body.agencyLogo);
    const agencyId = adminAgencyId(user);
    const now = Date.now();
    // Keep every administrator and linked driver in sync with the agency profile.
    db.users.forEach((item) => {
      if (item.role === 'admin' && adminAgencyId(item) === agencyId) {
        item.agencyId = agencyId;
        item.agencyName = agencyName;
        item.agencyLogo = agencyLogo;
        item.updatedAt = now;
      } else if (item.role === 'driver' && item.agencyId === agencyId) {
        item.agencyName = agencyName;
        item.agencyLogo = agencyLogo;
      }
    });
    saveDb();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'GET' && pathname === '/api/agencies') {
    return sendJson(res, 200, { agencies: agencyDirectory() });
  }

  if (method === 'POST' && pathname === '/api/driver/agency') {
    const user = requireDriver(req);
    const body = await readJsonBody(req);
    const agencyId = String(body.agencyId || '').trim();
    if (!agencyId) {
      throw new HttpError(400, 'Select a transportation agency.', 'INVALID_AGENCY');
    }
    if (user.travelActive) {
      throw new HttpError(409, 'Switch OFF TRAVEL before changing your transportation agency.', 'TRAVEL_ACTIVE');
    }
    const agency = findAgency(agencyId);
    if (!agency) {
      throw new HttpError(404, 'That transportation agency is not available. Choose another agency.', 'AGENCY_NOT_FOUND');
    }
    const sameAgency = user.agencyId === agency.id;
    const status = normalizeAgencyApprovalStatus(user.agencyApprovalStatus);
    if (!(sameAgency && (status === 'approved' || status === 'pending'))) {
      user.agencyApprovalStatus = 'pending';
      user.agencyRequestedAt = Date.now();
      user.agencyReviewedAt = null;
    }
    user.agencyId = agency.id;
    user.agencyName = agency.agencyName;
    user.agencyLogo = agency.agencyLogo || null;
    user.updatedAt = Date.now();
    saveDb();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'GET' && pathname === '/api/admin/drivers') {
    const admin = requireAdmin(req);
    const agencyId = adminAgencyId(admin);
    const drivers = db.users
      .filter((item) => item.role === 'driver' && item.agencyId === agencyId)
      .map(publicDriverApplication)
      .sort((a, b) => {
        const aPending = a.agencyApprovalStatus === 'pending' ? 0 : 1;
        const bPending = b.agencyApprovalStatus === 'pending' ? 0 : 1;
        if (aPending !== bPending) return aPending - bPending;
        return (b.agencyRequestedAt || 0) - (a.agencyRequestedAt || 0);
      });
    return sendJson(res, 200, {
      drivers,
      pendingCount: drivers.filter((item) => item.agencyApprovalStatus === 'pending').length
    });
  }

  if (method === 'POST' && pathname === '/api/admin/drivers/approval') {
    const admin = requireAdmin(req);
    const body = await readJsonBody(req);
    const driverId = String(body.driverId || '').trim();
    const decision = body.decision;
    if (!driverId) {
      throw new HttpError(400, 'Choose a driver request to review.', 'INVALID_DRIVER');
    }
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new HttpError(400, 'Choose whether to approve or reject this driver.', 'INVALID_DECISION');
    }
    if (!admin.agencyName) {
      throw new HttpError(409, 'Save your transportation agency name before reviewing driver requests.', 'AGENCY_PROFILE_REQUIRED');
    }
    const agencyId = adminAgencyId(admin);
    const driver = db.users.find((item) => item.id === driverId && item.role === 'driver' && item.agencyId === agencyId);
    if (!driver) {
      throw new HttpError(404, 'Driver request not found for your agency.', 'DRIVER_NOT_FOUND');
    }
    driver.agencyApprovalStatus = decision;
    driver.agencyReviewedAt = Date.now();
    driver.updatedAt = Date.now();
    let endedTravel = false;
    if (decision !== 'approved' && driver.travelActive) {
      driver.travelActive = false;
      const bus = db.buses[driver.id];
      if (bus) {
        bus.active = false;
        bus.updatedAt = Date.now();
      }
      endedTravel = true;
    }
    saveDb();
    if (endedTravel) broadcastBuses();
    return sendJson(res, 200, { driver: publicDriverApplication(driver) });
  }

  if (method === 'POST' && pathname === '/api/admin/drivers/update') {
    const admin = requireAdmin(req);
    const body = await readJsonBody(req);
    const driverId = String(body.driverId || '').trim();
    if (!driverId) {
      throw new HttpError(400, 'Choose a driver to edit.', 'INVALID_DRIVER');
    }
    if (!admin.agencyName) {
      throw new HttpError(409, 'Save your transportation agency name before updating driver details.', 'AGENCY_PROFILE_REQUIRED');
    }
    const agencyId = adminAgencyId(admin);
    const driver = db.users.find((item) => item.id === driverId && item.role === 'driver' && item.agencyId === agencyId);
    if (!driver) {
      throw new HttpError(404, 'Driver request not found for your agency.', 'DRIVER_NOT_FOUND');
    }
    const name = validateName(body.name);
    const hasPlate = Object.prototype.hasOwnProperty.call(body, 'busPlateNumber');
    const previousPlate = driver.busPlateNumber || null;
    let nextPlate = previousPlate;
    if (hasPlate) {
      const rawPlate = body.busPlateNumber;
      nextPlate = rawPlate === null || rawPlate === undefined || String(rawPlate).trim() === ''
        ? null
        : validatePlateNumber(rawPlate);
    }
    const plateChanged = nextPlate !== previousPlate;
    if (plateChanged && driver.travelActive) {
      throw new HttpError(409, "Switch OFF TRAVEL before changing this driver's bus plate number.", 'TRAVEL_ACTIVE');
    }
    if (plateChanged && nextPlate && db.users.some((item) => item.role === 'driver' && item.id !== driver.id && item.busPlateNumber === nextPlate)) {
      throw new HttpError(409, 'That bus plate number is already registered to another driver.', 'PLATE_TAKEN');
    }
    driver.name = name;
    driver.busPlateNumber = nextPlate;
    driver.updatedAt = Date.now();
    let liveBusChanged = false;
    const bus = db.buses[driver.id];
    if (bus) {
      if (bus.driverName !== name) {
        bus.driverName = name;
        if (bus.active) liveBusChanged = true;
      }
      if (bus.plateNumber !== nextPlate) bus.plateNumber = nextPlate;
    }
    saveDb();
    if (liveBusChanged) broadcastBuses();
    return sendJson(res, 200, { driver: publicDriverApplication(driver) });
  }

  if (method === 'POST' && pathname === '/api/admin/drivers/delete') {
    const admin = requireAdmin(req);
    const body = await readJsonBody(req);
    const driverId = String(body.driverId || '').trim();
    if (!driverId) {
      throw new HttpError(400, 'Choose a driver to remove.', 'INVALID_DRIVER');
    }
    const agencyId = adminAgencyId(admin);
    const driver = db.users.find((item) => item.id === driverId && item.role === 'driver' && item.agencyId === agencyId);
    if (!driver) {
      throw new HttpError(404, 'Driver request not found for your agency.', 'DRIVER_NOT_FOUND');
    }
    const now = Date.now();
    let endedTravel = false;
    if (driver.travelActive) {
      driver.travelActive = false;
      const bus = db.buses[driver.id];
      if (bus) {
        bus.active = false;
        bus.updatedAt = now;
      }
      endedTravel = true;
    }
    driver.agencyId = null;
    driver.agencyName = null;
    driver.agencyLogo = null;
    driver.agencyApprovalStatus = 'none';
    driver.agencyRequestedAt = null;
    driver.agencyReviewedAt = null;
    driver.updatedAt = now;
    saveDb();
    if (endedTravel) broadcastBuses();
    return sendJson(res, 200, { driver: { ...publicDriverApplication(driver), removed: true } });
  }

  if (method === 'GET' && pathname === '/api/admin/members') {
    const admin = requireAdmin(req);
    const agencyId = adminAgencyId(admin);
    const members = db.users
      .filter((item) => item.role === 'admin' && item.agencyId === agencyId && item.id !== admin.id)
      .map((item) => publicAdminMember(item, agencyId))
      .sort((a, b) => {
        const aPending = a.agencyApprovalStatus === 'pending' ? 0 : 1;
        const bPending = b.agencyApprovalStatus === 'pending' ? 0 : 1;
        if (aPending !== bPending) return aPending - bPending;
        return (b.agencyRequestedAt || 0) - (a.agencyRequestedAt || 0);
      });
    return sendJson(res, 200, { members });
  }

  if (method === 'POST' && pathname === '/api/admin/members/approval') {
    const admin = requireAdmin(req);
    const body = await readJsonBody(req);
    const memberId = String(body.memberId || '').trim();
    const decision = body.decision;
    if (!memberId) {
      throw new HttpError(400, 'Choose an administrator to review.', 'INVALID_MEMBER');
    }
    if (memberId === admin.id) {
      throw new HttpError(400, 'You cannot review your own account.', 'INVALID_MEMBER');
    }
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new HttpError(400, 'Choose whether to approve or decline this administrator.', 'INVALID_DECISION');
    }
    const agencyId = adminAgencyId(admin);
    const member = db.users.find((item) => item.id === memberId && item.role === 'admin' && item.agencyId === agencyId);
    if (!member) {
      throw new HttpError(404, 'Administrator not found for your agency.', 'MEMBER_NOT_FOUND');
    }
    if (member.id === agencyId) {
      throw new HttpError(403, 'The agency owner account cannot be changed here.', 'OWNER_PROTECTED');
    }
    const now = Date.now();
    if (decision === 'approved') {
      member.agencyApprovalStatus = 'approved';
      member.agencyReviewedAt = now;
    } else {
      member.agencyId = null;
      member.agencyName = null;
      member.agencyLogo = null;
      member.agencyApprovalStatus = 'none';
      member.agencyRequestedAt = null;
      member.agencyReviewedAt = null;
    }
    member.updatedAt = now;
    saveDb();
    return sendJson(res, 200, { member: publicAdminMember(member, agencyId) });
  }

  if (method === 'POST' && pathname === '/api/admin/members/update') {
    const admin = requireAdmin(req);
    const body = await readJsonBody(req);
    const memberId = String(body.memberId || '').trim();
    if (!memberId) {
      throw new HttpError(400, 'Choose an administrator to edit.', 'INVALID_MEMBER');
    }
    if (memberId === admin.id) {
      throw new HttpError(400, 'Use the profile popup to edit your own account.', 'INVALID_MEMBER');
    }
    const agencyId = adminAgencyId(admin);
    const member = db.users.find((item) => item.id === memberId && item.role === 'admin' && item.agencyId === agencyId);
    if (!member) {
      throw new HttpError(404, 'Administrator not found for your agency.', 'MEMBER_NOT_FOUND');
    }
    if (member.id === agencyId) {
      throw new HttpError(403, 'The agency owner account cannot be changed here.', 'OWNER_PROTECTED');
    }
    member.name = validateName(body.name);
    member.updatedAt = Date.now();
    saveDb();
    return sendJson(res, 200, { member: publicAdminMember(member, agencyId) });
  }

  if (method === 'POST' && pathname === '/api/admin/members/delete') {
    const admin = requireAdmin(req);
    const body = await readJsonBody(req);
    const memberId = String(body.memberId || '').trim();
    if (!memberId) {
      throw new HttpError(400, 'Choose an administrator to remove.', 'INVALID_MEMBER');
    }
    if (memberId === admin.id) {
      throw new HttpError(400, 'You cannot remove your own account.', 'INVALID_MEMBER');
    }
    const agencyId = adminAgencyId(admin);
    const member = db.users.find((item) => item.id === memberId && item.role === 'admin' && item.agencyId === agencyId);
    if (!member) {
      throw new HttpError(404, 'Administrator not found for your agency.', 'MEMBER_NOT_FOUND');
    }
    if (member.id === agencyId) {
      throw new HttpError(403, 'The agency owner account cannot be changed here.', 'OWNER_PROTECTED');
    }
    const now = Date.now();
    member.agencyId = null;
    member.agencyName = null;
    member.agencyLogo = null;
    member.agencyApprovalStatus = 'none';
    member.agencyRequestedAt = null;
    member.agencyReviewedAt = null;
    member.updatedAt = now;
    saveDb();
    return sendJson(res, 200, { member: { ...publicAdminMember(member, agencyId), removed: true } });
  }

  if (method === 'GET' && pathname === '/api/buses') {
    return sendJson(res, 200, { buses: listActiveBuses() });
  }

  if (method === 'POST' && pathname === '/api/driver/bus') {
    const user = requireDriver(req);
    const body = await readJsonBody(req);
    if (user.travelActive) {
      throw new HttpError(409, 'End your current travel before changing the bus plate number.', 'TRAVEL_ACTIVE');
    }
    const plate = validatePlateNumber(body.plateNumber);
    if (db.users.some((item) => item.role === 'driver' && item.id !== user.id && item.busPlateNumber === plate)) {
      throw new HttpError(409, 'That bus plate number is already registered to another driver.', 'PLATE_TAKEN');
    }
    user.busPlateNumber = plate;
    const bus = db.buses[user.id];
    if (bus && !bus.active) bus.plateNumber = plate;
    saveDb();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/driver/travel') {
    const user = requireDriver(req);
    const body = await readJsonBody(req);
    if (typeof body.active !== 'boolean') {
      throw new HttpError(400, 'Specify whether travel is starting or ending.', 'INVALID_STATE');
    }
    const now = Date.now();
    if (body.active) {
      if (!user.busPlateNumber) {
        throw new HttpError(409, 'Set your bus plate number before starting travel.', 'PLATE_REQUIRED');
      }
      assertDriverApprovedForTravel(user);
      const fix = cleanLocation(body);
      if (!fix) {
        throw new HttpError(400, 'A valid GPS location is required to start travel.', 'INVALID_LOCATION');
      }
      user.travelActive = true;
      db.buses[user.id] = {
        id: user.id,
        driverName: user.name,
        plateNumber: user.busPlateNumber,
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
      user.travelActive = false;
      const bus = db.buses[user.id];
      if (bus) {
        bus.active = false;
        bus.updatedAt = now;
      }
    }
    saveDb();
    broadcastBuses();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/driver/location') {
    const user = requireDriver(req);
    const body = await readJsonBody(req);
    const bus = db.buses[user.id];
    if (!user.travelActive || !bus || !bus.active) {
      throw new HttpError(409, 'Start travel before sharing your location.', 'NOT_TRAVELING');
    }
    try {
      assertDriverApprovedForTravel(user);
    } catch (error) {
      user.travelActive = false;
      bus.active = false;
      bus.updatedAt = Date.now();
      saveDb();
      broadcastBuses();
      throw error;
    }
    const fix = cleanLocation(body);
    bus.lat = fix.lat;
    bus.lng = fix.lng;
    bus.accuracy = fix.accuracy;
    bus.speed = fix.speed;
    bus.heading = fix.heading;
    bus.updatedAt = Date.now();
    saveDb();
    broadcastBuses();
    return sendJson(res, 200, { ok: true, updatedAt: bus.updatedAt });
  }

  throw new HttpError(404, 'API endpoint not found.', 'NOT_FOUND');
}

/* --------------------------------------------------------------------------
   Static files
   -------------------------------------------------------------------------- */

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }

  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch (error) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  if (relative === '/' || relative === '') relative = '/index.html';
  if (relative === '/login' || relative === '/login/') relative = '/pages/login.html';
  if (relative === '/signup' || relative === '/signup/') relative = '/pages/signup.html';
  if (relative === '/admin' || relative === '/admin/') relative = '/pages/admin.html';

  const normalized = path.posix.normalize(relative);
  if (normalized.includes('\0') || normalized.startsWith('/.')) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const firstSegment = normalized.split('/').filter(Boolean)[0] || '';
  if (firstSegment === 'data' || firstSegment === 'node_modules' || firstSegment === 'firebase' || firstSegment === 'docs') {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const filePath = path.join(ROOT, normalized);
  if (!filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    };
    if (path.basename(filePath) === 'server.js') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath)
      .on('error', () => {
        res.destroy();
      })
      .pipe(res);
  });
}

/* --------------------------------------------------------------------------
   Request dispatcher
   -------------------------------------------------------------------------- */

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch (error) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, pathname);
    } catch (error) {
      if (res.headersSent) {
        try {
          res.end();
        } catch (closeError) {
          // ignore
        }
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message, code: error.code });
      } else {
        console.error('[waypoint] API error:', error);
        sendJson(res, 500, { error: 'Something went wrong on the server. Please try again.', code: 'SERVER_ERROR' });
      }
    }
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Waypoint Maps is running at http://localhost:${PORT}`);
  console.log(`Live tracking data file: ${DB_FILE}`);
  console.log('Tip: geolocation works on http://localhost and HTTPS. For phone testing over a LAN, use HTTPS.');
});

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=3001 node server.js`);
  } else {
    console.error('[waypoint] Server error:', error);
  }
  process.exit(1);
});

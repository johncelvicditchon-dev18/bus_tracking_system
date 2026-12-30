/* ==========================================================================
   Waypoint backend adapter
   1. Firebase mode (default when assets/js/firebase-config.js has a project config):
      Firebase Authentication handles login/signup/logout, Cloud Firestore
      stores organized profile, driver and plate documents, and Firebase
      Realtime Database stores live driver coordinates (lat/lng) and travel
      status for instant passenger updates.
   2. Server mode: the bundled Node API (server.js) when it is reachable.
   3. Local mode: a browser-local store (localStorage + BroadcastChannel) so
      the static page still works on any file server or when opened via file://.
   ========================================================================== */

(() => {
  'use strict';

  // Resolve /api from the app root so pages under /pages/ still reach the
  // bundled Node server (assets/js/backend.js → ../../api).
  const BACKEND_SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';
  const API_BASE = BACKEND_SCRIPT_URL
    ? new URL('../../api', BACKEND_SCRIPT_URL).href.replace(/\/$/, '')
    : 'api';
  const LOCAL_USERS_KEY = 'waypoint.users.v1';
  const LOCAL_BUSES_KEY = 'waypoint.buses.v1';
  const LOCAL_SESSION_KEY = 'waypoint.session.v1';
  const CHANNEL_NAME = 'waypoint-buses';
  const BUS_STALE_MS = 120000; // same threshold as server.js
  const EMAIL_RE = /^[a-z0-9._%+-]+@gmail\.com$/i;
  const PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,128}$/;
  const PASSWORD_MESSAGE = 'Password must contain at least 8 characters, including uppercase, lowercase, a number, and a special character.';
  const MAX_AGENCY_NAME_LENGTH = 100;
  const MAX_AGENCY_LOGO_BYTES = 600 * 1024;
  const AGENCY_LOGO_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

  let mode = null;
  let initPromise = null;
  let channel = null;
  const localBusListeners = new Set();
  const localDriverListeners = new Set();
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
    if (!PASSWORD_RE.test(password)) throw makeError(PASSWORD_MESSAGE, 400, 'INVALID_PASSWORD');
    return password;
  }

  function validateName(value) {
    const name = String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (name.length < 2 || name.length > 60) {
      throw makeError('Please enter your full name (2–60 characters).', 400, 'INVALID_NAME');
    }
    return name;
  }

  function validateRole(value) {
    if (value !== 'driver' && value !== 'passenger' && value !== 'admin') {
      throw makeError('Choose whether you are signing up as a passenger, a bus driver, or an administrator.', 400, 'INVALID_ROLE');
    }
    return value;
  }

  function validateAgencyName(value) {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > MAX_AGENCY_NAME_LENGTH) {
      throw makeError(`Transportation agency name must be 2-${MAX_AGENCY_NAME_LENGTH} characters.`, 400, 'INVALID_AGENCY_NAME');
    }
    return name;
  }

  function validateAgencyLogo(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') {
      throw makeError('Upload a PNG, JPG, or WebP agency logo.', 400, 'INVALID_AGENCY_LOGO');
    }
    const match = AGENCY_LOGO_RE.exec(value);
    if (!match) {
      throw makeError('Upload a PNG, JPG, or WebP agency logo.', 400, 'INVALID_AGENCY_LOGO');
    }
    let bytes;
    try {
      bytes = window.atob(match[2]);
    } catch (error) {
      throw makeError('Upload a PNG, JPG, or WebP agency logo.', 400, 'INVALID_AGENCY_LOGO');
    }
    if (!bytes.length || bytes.length > MAX_AGENCY_LOGO_BYTES) {
      throw makeError('Agency logo must be 600 KB or smaller.', 400, 'INVALID_AGENCY_LOGO');
    }
    return value;
  }

  function profileAgencyName(value) {
    return typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ') : null;
  }

  function profileAgencyLogo(value) {
    return typeof value === 'string' && AGENCY_LOGO_RE.test(value) ? value : null;
  }

  function validatePlateNumber(value) {
    const plate = String(value || '').trim();
    if (plate.length < 4 || plate.length > 15) {
      throw makeError('Bus plate number must be 4–15 characters.', 400, 'INVALID_PLATE');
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
     Firebase mode (Authentication + Cloud Firestore + Realtime Database)

     Cloud Firestore documents (durable, organized records):
       users/{uid}     = { uid, name, email, role, busPlateNumber, travelActive,
                           provider?, createdAt, updatedAt }
       plates/{plate}  = { plate, uid, updatedAt }  (unique Bus Plate reservation)
       drivers/{uid}   = { id, driverName, plateNumber, travelActive, createdAt,
                           startedAt?, updatedAt }   (public driver directory)

     Realtime Database JSON (fast live updates + onDisconnect):
       liveDrivers/{uid} = { id, driverName, plateNumber, travelActive,
                             lat, lng, accuracy?, speed?, heading?,
                             startedAt?, updatedAt }
     Firestore stores the stable profile/directory documents; Realtime Database
     stores the high-frequency live GPS JSON that passengers listen to.
     Passwords are handled by Firebase Authentication and never stored here.
     ------------------------------------------------------------------------ */

  const FIREBASE_SDK_VERSION = window.WAYPOINT_FIREBASE_SDK_VERSION || '13.5.1';
  const FIREBASE_CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

  let fb = null;
  let fbReady = null;
  let fbServerOffset = 0;
  let fbTravel = { uid: null, active: false };
  let fbOnDisconnectUid = null;

  function firebaseConfig() {
    const config = window.WAYPOINT_FIREBASE_CONFIG;
    if (!config || typeof config !== 'object') return null;
    if (!config.apiKey || !config.projectId || !config.databaseURL) return null;
    return config;
  }

  function fbNow() {
    return Date.now() + fbServerOffset;
  }

  function toNumberOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function firebaseError(error, fallbackMessage, context) {
    const rawCode = String((error && (error.code || error.name)) || '');
    const message = String((error && error.message) || '');
    const bare = rawCode.replace(/^(auth|database)\//i, '').toLowerCase();

    if (bare === 'permission-denied' || /PERMISSION_DENIED/i.test(message)) {
      return makeError(
        'Firebase security rules blocked this action. Publish firebase/firestore.rules and firebase/database.rules.json in the Firebase console and try again.',
        403,
        'PERMISSION_DENIED'
      );
    }

    const providerMessage = context === 'google'
      ? 'Google sign-in is not enabled for this Firebase project. In the Firebase console open Authentication → Sign-in method and enable Google.'
      : 'Email/password sign-in is not enabled for this Firebase project. In the Firebase console open Authentication → Sign-in method and enable Email/Password.';
    const table = {
      'email-already-in-use': [409, 'EMAIL_TAKEN', 'An account with this Gmail address already exists. Try signing in instead.'],
      'invalid-email': [400, 'INVALID_EMAIL', 'Enter a valid Gmail address ending in @gmail.com.'],
      'missing-email': [400, 'INVALID_EMAIL', 'Enter a valid Gmail address ending in @gmail.com.'],
      'weak-password': [400, 'INVALID_PASSWORD', PASSWORD_MESSAGE],
      'password-does-not-meet-requirements': [400, 'INVALID_PASSWORD', PASSWORD_MESSAGE],
      'invalid-credential': [401, 'INVALID_CREDENTIALS', 'Incorrect Gmail address or password.'],
      'invalid-login-credentials': [401, 'INVALID_CREDENTIALS', 'Incorrect Gmail address or password.'],
      'wrong-password': [401, 'INVALID_CREDENTIALS', 'Incorrect Gmail address or password.'],
      'user-not-found': [401, 'INVALID_CREDENTIALS', 'Incorrect Gmail address or password.'],
      'user-disabled': [403, 'USER_DISABLED', 'This account has been disabled.'],
      'too-many-requests': [429, 'TOO_MANY_REQUESTS', 'Too many attempts. Wait a few minutes and try again.'],
      'network-request-failed': [0, 'NETWORK', 'Could not reach Firebase. Check your internet connection and try again.'],
      'configuration-not-found': [503, 'PROVIDER_DISABLED', providerMessage],
      'operation-not-allowed': [503, 'PROVIDER_DISABLED', providerMessage],
      'unauthorized-domain': [403, 'UNAUTHORIZED_DOMAIN', 'This website domain is not authorised for Firebase Authentication. Add it under Authentication → Settings → Authorized domains.'],
      'invalid-api-key': [403, 'INVALID_API_KEY', 'The Firebase API key in assets/js/firebase-config.js is not valid for this project.'],
      'api-key-not-valid': [403, 'INVALID_API_KEY', 'The Firebase API key in assets/js/firebase-config.js is not valid for this project.'],
      'popup-closed-by-user': [0, 'POPUP_CLOSED', 'Google sign-in was cancelled.'],
      'cancelled-popup-request': [0, 'POPUP_CLOSED', 'Google sign-in was cancelled.'],
      'popup-blocked': [0, 'POPUP_BLOCKED', 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.'],
      'account-exists-with-different-credential': [409, 'ACCOUNT_EXISTS', 'An account with this Gmail address already exists. Sign in with your email and password instead.'],
      'credential-already-in-use': [409, 'ACCOUNT_EXISTS', 'This Google account is already linked to another account.']
    };
    const entry = table[bare];
    if (entry) return makeError(entry[2], entry[0], entry[1]);
    return makeError(fallbackMessage || message || 'Firebase request failed. Please try again.', 500, 'FIREBASE_ERROR');
  }

  async function cleanupAuthUser(instance, user) {
    try {
      await instance.authMod.deleteUser(user);
    } catch (error) {
      // ignore
    }
    try {
      await instance.authMod.signOut(instance.auth);
    } catch (error) {
      // ignore
    }
  }

  function firestoreDoc(instance, ...segments) {
    return instance.fsMod.doc(instance.fs, ...segments);
  }

  function firestoreDriversObject(snapshot) {
    const drivers = {};
    try {
      snapshot.forEach((docSnap) => {
        drivers[docSnap.id] = docSnap.data() || {};
      });
    } catch (error) {
      // ignore malformed snapshots
    }
    return drivers;
  }

  async function reserveFirebasePlate(instance, plate, uid) {
    const now = fbNow();
    const plateRef = firestoreDoc(instance, 'plates', plate);
    return instance.fsMod.runTransaction(instance.fs, async (transaction) => {
      const snapshot = await transaction.get(plateRef);
      if (snapshot.exists()) {
        const owner = snapshot.data() && snapshot.data().uid;
        if (owner !== uid) return false;
      }
      transaction.set(plateRef, { plate, uid, updatedAt: now });
      return true;
    });
  }

  async function releaseFirebasePlate(instance, plate, uid) {
    if (!plate) return;
    try {
      const plateRef = firestoreDoc(instance, 'plates', plate);
      const snapshot = await instance.fsMod.getDoc(plateRef);
      if (snapshot.exists() && snapshot.data() && snapshot.data().uid === uid) {
        await instance.fsMod.deleteDoc(plateRef);
      }
    } catch (error) {
      // Best effort cleanup only.
    }
  }

  async function readLegacyRealtimeProfile(instance, uid) {
    try {
      const snapshot = await instance.dbMod.get(instance.dbMod.ref(instance.db, `users/${uid}`));
      const data = snapshot.val();
      return data && typeof data === 'object' ? data : null;
    } catch (error) {
      return null;
    }
  }

  async function migrateLegacyProfile(instance, user, data) {
    const now = fbNow();
    const profile = profileFrom(user, data);
    const record = {
      uid: user.uid,
      name: profile.name,
      email: profile.email,
      role: profile.role,
      busPlateNumber: profile.busPlateNumber || null,
      travelActive: profile.travelActive,
      agencyName: profile.agencyName || null,
      agencyLogo: profile.agencyLogo || null,
      provider: String((data && data.provider) || 'password'),
      createdAt: Number(data && data.createdAt) || now,
      updatedAt: now
    };
    await instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), record, { merge: true });
    if (profile.role === 'driver') {
      let live = null;
      try {
        const snapshot = await instance.dbMod.get(instance.dbMod.ref(instance.db, `drivers/${user.uid}`));
        live = snapshot.val();
      } catch (error) {
        live = null;
      }
      const plate = profile.busPlateNumber || (live && live.plateNumber) || null;
      if (plate) {
        try {
          await instance.fsMod.runTransaction(instance.fs, async (transaction) => {
            const plateRef = firestoreDoc(instance, 'plates', plate);
            const plateSnapshot = await transaction.get(plateRef);
            if (!plateSnapshot.exists() || (plateSnapshot.data() && plateSnapshot.data().uid === user.uid)) {
              transaction.set(plateRef, { plate, uid: user.uid, updatedAt: now });
            }
            transaction.set(firestoreDoc(instance, 'drivers', user.uid), {
              id: user.uid,
              driverName: profile.name,
              plateNumber: plate,
              travelActive: Boolean(live && live.travelActive === true && profile.travelActive),
              createdAt: record.createdAt,
              updatedAt: Number(live && live.updatedAt) || now
            }, { merge: true });
          });
        } catch (error) {
          // Migration is best-effort; the profile still works.
        }
      }
    }
    return profile;
  }

  async function loadFirebase() {
    if (fb) return fb;
    if (!fbReady) {
      fbReady = (async () => {
        const config = firebaseConfig();
        if (!config) throw makeError('Firebase is not configured.', 0, 'NOT_CONFIGURED');
        const [appMod, authMod, dbMod, fsMod] = await Promise.all([
          import(`${FIREBASE_CDN}/firebase-app.js`),
          import(`${FIREBASE_CDN}/firebase-auth.js`),
          import(`${FIREBASE_CDN}/firebase-database.js`),
          import(`${FIREBASE_CDN}/firebase-firestore.js`)
        ]);
        const app = appMod.initializeApp(config);
        const auth = authMod.getAuth(app);
        const db = dbMod.getDatabase(app);
        const fs = fsMod.getFirestore(app);
        if (typeof auth.authStateReady === 'function') await auth.authStateReady();
        try {
          dbMod.onValue(
            dbMod.ref(db, '.info/serverTimeOffset'),
            (snapshot) => {
              const offset = Number(snapshot.val());
              fbServerOffset = Number.isFinite(offset) ? offset : 0;
            },
            () => {
              fbServerOffset = 0;
            }
          );
        } catch (error) {
          fbServerOffset = 0;
        }
        fb = { app, auth, db, fs, appMod, authMod, dbMod, fsMod };
        return fb;
      })();
      fbReady.catch(() => {});
    }
    return fbReady;
  }

  function profileFrom(user, data) {
    const email = normalizeEmail((data && data.email) || (user && user.email) || '');
    const fallbackName = (user && user.displayName) || (email ? email.split('@')[0] : 'Passenger');
    return {
      id: user.uid,
      name: String((data && data.name) || fallbackName).trim() || 'Passenger',
      email,
      role: data && data.role === 'driver' ? 'driver' : (data && data.role === 'admin' ? 'admin' : 'passenger'),
      busPlateNumber: (data && data.busPlateNumber) || null,
      travelActive: Boolean(data && data.travelActive),
      agencyName: profileAgencyName(data && data.agencyName),
      agencyLogo: profileAgencyLogo(data && data.agencyLogo)
    };
  }

  async function readProfile(instance, user) {
    const snapshot = await instance.fsMod.getDoc(firestoreDoc(instance, 'users', user.uid));
    if (snapshot.exists()) {
      const data = snapshot.data();
      if (data && typeof data === 'object') return profileFrom(user, data);
    }
    // Migrate profiles created by the earlier Realtime Database-only version.
    const legacy = await readLegacyRealtimeProfile(instance, user.uid);
    if (!legacy) return null;
    return migrateLegacyProfile(instance, user, legacy);
  }

  async function ensureProfile(instance, user) {
    const existing = await readProfile(instance, user);
    if (existing) {
      // Reconcile a durable ON TRAVEL flag with the live Realtime Database
      // record; if the previous session disconnected, stop showing as active.
      if (existing.role === 'driver' && existing.travelActive) {
        let liveActive = false;
        try {
          const snapshot = await instance.dbMod.get(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`));
          const live = snapshot.val();
          const liveUpdatedAt = Number(live && live.updatedAt) || 0;
          liveActive = Boolean(
            live &&
            live.travelActive === true &&
            liveUpdatedAt > 0 &&
            fbNow() - liveUpdatedAt <= BUS_STALE_MS
          );
        } catch (error) {
          liveActive = false;
        }
        if (!liveActive) {
          const now = fbNow();
          await Promise.allSettled([
            instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
              travelActive: false,
              updatedAt: now
            }, { merge: true }),
            instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
              travelActive: false,
              updatedAt: now
            }, { merge: true })
          ]);
          existing.travelActive = false;
        }
      }
      fbTravel = { uid: user.uid, active: existing.travelActive };
      return existing;
    }
    // Firebase Auth user without a Firestore profile (for example an account
    // created by hand in the Firebase console): create a passenger document.
    const now = fbNow();
    const email = normalizeEmail(user.email || '');
    const rawName = String(user.displayName || (email ? email.split('@')[0] : 'Passenger')).trim().replace(/\s+/g, ' ');
    const name = rawName.length >= 2 ? rawName.slice(0, 60) : 'Passenger';
    const record = {
      uid: user.uid,
      name,
      email,
      role: 'passenger',
      busPlateNumber: null,
      travelActive: false,
      agencyName: null,
      agencyLogo: null,
      provider: 'password',
      createdAt: now,
      updatedAt: now
    };
    await instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), record);
    fbTravel = { uid: user.uid, active: false };
    return profileFrom(user, record);
  }

  function requireFirebaseUser(instance) {
    const user = instance.auth.currentUser;
    if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
    return user;
  }

  function setOnDisconnect(instance, uid, register) {
    const { ref, onDisconnect } = instance.dbMod;
    [`liveDrivers/${uid}/travelActive`, `users/${uid}/travelActive`].forEach((path) => {
      try {
        const handler = onDisconnect(ref(instance.db, path));
        const result = register ? handler.set(false) : handler.cancel();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (error) {
        // Best effort only; passengers ignore buses silent for BUS_STALE_MS.
      }
    });
    if (register) fbOnDisconnectUid = uid;
    else if (fbOnDisconnectUid === uid) fbOnDisconnectUid = null;
  }

  function normalizeDriverRecord(key, data) {
    if (!data || typeof data !== 'object') return null;
    const id = String(data.id || key || '').trim();
    if (!id) return null;
    return {
      id,
      driverName: String(data.driverName || data.name || 'Unknown driver'),
      plateNumber: String(data.plateNumber || '').trim(),
      travelActive: data.travelActive === true,
      hasTravelFlag: typeof data.travelActive === 'boolean',
      updatedAt: Number(data.updatedAt) || 0,
      startedAt: Number(data.startedAt) || 0,
      lat: toNumberOrNull(data.lat),
      lng: toNumberOrNull(data.lng),
      accuracy: toNumberOrNull(data.accuracy),
      speed: toNumberOrNull(data.speed),
      heading: toNumberOrNull(data.heading)
    };
  }

  function indexDriverRecords(value, target) {
    if (!value || typeof value !== 'object') return target;
    Object.keys(value).forEach((key) => {
      const record = normalizeDriverRecord(key, value[key]);
      if (record) target.set(record.id, record);
    });
    return target;
  }

  // Firestore holds the durable driver directory; Realtime Database holds the
  // fast-changing live GPS JSON. Merge both so passengers see up-to-date status.
  function mergeDrivers(fsValue, liveValue, legacyValue, now) {
    const directory = new Map();
    indexDriverRecords(legacyValue, directory);
    indexDriverRecords(fsValue, directory);
    const live = indexDriverRecords(liveValue, new Map());
    const ids = new Set([...directory.keys(), ...live.keys()]);
    const list = [];
    ids.forEach((id) => {
      const dir = directory.get(id) || null;
      const liveRec = live.get(id) || null;
      const plateNumber = (dir && dir.plateNumber) || (liveRec && liveRec.plateNumber) || '';
      if (!plateNumber) return;
      const updatedAt = Math.max(dir ? dir.updatedAt : 0, liveRec ? liveRec.updatedAt : 0);
      const dirActive = Boolean(dir && dir.travelActive);
      const liveActive = liveRec ? liveRec.travelActive === true : false;
      // An explicit `travelActive: false` in Realtime Database (for example
      // written by onDisconnect) immediately switches the driver OFF TRAVEL.
      const travelActive = liveRec && liveRec.hasTravelFlag && !liveActive
        ? false
        : (dirActive || liveActive);
      const fresh = updatedAt > 0 && now - updatedAt <= BUS_STALE_MS;
      list.push({
        id,
        driverName: (dir && dir.driverName) || (liveRec && liveRec.driverName) || 'Unknown driver',
        plateNumber,
        travelActive: travelActive && fresh,
        updatedAt,
        startedAt: (liveRec && liveRec.startedAt) || (dir && dir.startedAt) || updatedAt,
        lat: liveRec && liveRec.lat !== null ? liveRec.lat : (dir ? dir.lat : null),
        lng: liveRec && liveRec.lng !== null ? liveRec.lng : (dir ? dir.lng : null),
        accuracy: liveRec && liveRec.accuracy !== null ? liveRec.accuracy : (dir ? dir.accuracy : null),
        speed: liveRec && liveRec.speed !== null ? liveRec.speed : (dir ? dir.speed : null),
        heading: liveRec && liveRec.heading !== null ? liveRec.heading : (dir ? dir.heading : null)
      });
    });
    return list.sort((a, b) => {
      if (a.travelActive !== b.travelActive) return a.travelActive ? -1 : 1;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.plateNumber.localeCompare(b.plateNumber);
    });
  }

  function activeBusesFromDrivers(drivers) {
    return (Array.isArray(drivers) ? drivers : [])
      .filter((driver) => driver && driver.travelActive === true && driver.id)
      .map((driver) => ({
        id: driver.id,
        driverName: driver.driverName,
        plateNumber: driver.plateNumber,
        lat: driver.lat,
        lng: driver.lng,
        accuracy: driver.accuracy,
        speed: driver.speed,
        heading: driver.heading,
        updatedAt: driver.updatedAt,
        startedAt: driver.startedAt || driver.updatedAt,
        active: true
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  const firebase = {
    async me() {
      try {
        const instance = await loadFirebase();
        const user = instance.auth.currentUser;
        if (!user) return null;
        return await ensureProfile(instance, user);
      } catch (error) {
        return null;
      }
    },

    async signup(payload) {
      const instance = await loadFirebase();
      const name = validateName(payload && payload.name);
      const email = validateEmail(payload && payload.email);
      const password = validatePassword(payload && payload.password, { strict: true });
      const role = validateRole(payload && payload.role);
      const isDriver = role === 'driver';
      // Drivers add their Bus Plate Number later in the driver dashboard, so
      // a new driver account always starts without a plate.

      let credential;
      try {
        credential = await instance.authMod.createUserWithEmailAndPassword(instance.auth, email, password);
      } catch (error) {
        throw firebaseError(error);
      }
      const user = credential.user;
      const now = fbNow();

      const profileRecord = {
        uid: user.uid,
        name,
        email,
        role,
        busPlateNumber: null,
        travelActive: false,
        agencyName: null,
        agencyLogo: null,
        provider: 'password',
        createdAt: now,
        updatedAt: now
      };
      try {
        try {
          await instance.authMod.updateProfile(user, { displayName: name });
        } catch (profileError) {
          // Display name is optional; users/{uid} is the source of truth.
        }
        await instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), profileRecord);
        if (isDriver) {
          // The public Firestore driver document lets passengers see the
          // driver and their OFF TRAVEL / ON TRAVEL status once a plate is set.
          await instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
            id: user.uid,
            driverName: name,
            plateNumber: null,
            travelActive: false,
            createdAt: now,
            updatedAt: now
          });
        }
      } catch (error) {
        // Never leave a half-created account behind if the profile failed.
        if (isDriver) {
          try {
            await instance.fsMod.deleteDoc(firestoreDoc(instance, 'drivers', user.uid));
          } catch (cleanupError) {
            // ignore
          }
        }
        try {
          await instance.fsMod.deleteDoc(firestoreDoc(instance, 'users', user.uid));
        } catch (cleanupError) {
          // ignore
        }
        await cleanupAuthUser(instance, user);
        throw firebaseError(error);
      }
      fbTravel = { uid: user.uid, active: false };
      return profileFrom(user, profileRecord);
    },

    async signInWithGoogle(options) {
      const requested = options && typeof options === 'object' ? options : {};
      const hasRole = requested.role !== undefined && requested.role !== null && requested.role !== '';
      const role = hasRole ? validateRole(requested.role) : null;
      const instance = await loadFirebase();
      const provider = new instance.authMod.GoogleAuthProvider();
      // Always let the person pick which Google account to use.
      provider.setCustomParameters({ prompt: 'select_account' });

      let credential;
      try {
        credential = await instance.authMod.signInWithPopup(instance.auth, provider);
      } catch (error) {
        throw firebaseError(error, null, 'google');
      }
      const user = credential.user;
      let additional = null;
      try {
        additional = typeof instance.authMod.getAdditionalUserInfo === 'function'
          ? instance.authMod.getAdditionalUserInfo(credential)
          : null;
      } catch (error) {
        additional = null;
      }
      const isNewUser = Boolean(additional && additional.isNewUser);

      // Only a brand-new Firebase Auth user may be deleted if setup fails;
      // an existing account must never be removed.
      const abandon = async () => {
        if (isNewUser) await cleanupAuthUser(instance, user);
        else {
          try {
            await instance.authMod.signOut(instance.auth);
          } catch (cleanupError) {
            // ignore
          }
        }
      };

      let existing = null;
      try {
        existing = await readProfile(instance, user);
      } catch (error) {
        await abandon();
        throw firebaseError(error, null, 'google');
      }

      if (existing) {
        fbTravel = { uid: user.uid, active: existing.travelActive };
        return existing;
      }

      const email = normalizeEmail(user.email || '');
      if (!EMAIL_RE.test(email)) {
        await abandon();
        throw makeError('Use a Gmail address (@gmail.com) to continue with Google.', 403, 'INVALID_EMAIL');
      }

      // A brand-new Google account may only be created after the person has
      // explicitly chosen Passenger, Bus driver, or Administrator on signup.html.
      if (!role) {
        await abandon();
        throw makeError('No account exists for this Google account yet. Create an account to choose Passenger, Bus driver, or Administrator.', 404, 'ROLE_REQUIRED');
      }

      // New Google accounts take the role chosen on signup.html. Drivers join
      // the public driver directory without a plate and add their Bus Plate
      // Number later in the driver dashboard.
      const rawName = (String(user.displayName || email.split('@')[0]) || '').trim().replace(/\s+/g, ' ').toUpperCase();
      const fallbackName = role === 'driver' ? 'Bus Driver' : (role === 'admin' ? 'Administrator' : 'Passenger');
      const name = rawName.length >= 2 ? rawName.slice(0, 60) : fallbackName;
      const now = fbNow();
      const profileRecord = {
        uid: user.uid,
        name,
        email,
        role,
        busPlateNumber: null,
        travelActive: false,
        agencyName: null,
        agencyLogo: null,
        provider: 'google.com',
        createdAt: now,
        updatedAt: now
      };
      try {
        await instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), profileRecord);
        if (role === 'driver') {
          await instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
            id: user.uid,
            driverName: name,
            plateNumber: null,
            travelActive: false,
            createdAt: now,
            updatedAt: now
          });
        }
      } catch (error) {
        await Promise.allSettled([
          instance.fsMod.deleteDoc(firestoreDoc(instance, 'users', user.uid)),
          role === 'driver'
            ? instance.fsMod.deleteDoc(firestoreDoc(instance, 'drivers', user.uid))
            : Promise.resolve()
        ]);
        await abandon();
        throw firebaseError(error, null, 'google');
      }
      fbTravel = { uid: user.uid, active: false };
      return profileFrom(user, profileRecord);
    },

    async login(payload) {
      const instance = await loadFirebase();
      const email = validateEmail(payload && payload.email);
      const password = String((payload && payload.password) || '');
      if (!password) throw makeError('Enter your password.', 400, 'INVALID_PASSWORD');
      let credential;
      try {
        credential = await instance.authMod.signInWithEmailAndPassword(instance.auth, email, password);
      } catch (error) {
        throw firebaseError(error);
      }
      try {
        return await ensureProfile(instance, credential.user);
      } catch (error) {
        try {
          await instance.authMod.signOut(instance.auth);
        } catch (cleanupError) {
          // ignore
        }
        throw firebaseError(error);
      }
    },

    async logout() {
      fbTravel = { uid: null, active: false };
      fbOnDisconnectUid = null;
      try {
        const instance = await loadFirebase();
        const user = instance.auth.currentUser;
        if (user) {
          try {
            const profile = await readProfile(instance, user);
            if (profile && profile.role === 'driver' && profile.travelActive) {
              const now = fbNow();
              await Promise.allSettled([
                instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
                  travelActive: false,
                  updatedAt: now
                }, { merge: true }),
                instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
                  travelActive: false,
                  updatedAt: now
                }, { merge: true }),
                instance.dbMod.update(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), {
                  travelActive: false,
                  updatedAt: now
                })
              ]);
            }
          } catch (error) {
            // Signing out still succeeds; passengers prune the bus after two minutes.
          }
          setOnDisconnect(instance, user.uid, false);
        }
        await instance.authMod.signOut(instance.auth);
      } catch (error) {
        // Local auth state is cleared by signOut when Firebase is reachable.
      }
    },

    async setBusPlate(plateNumber) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'driver') throw makeError('Only bus driver accounts can do this.', 403, 'FORBIDDEN');
      if (profile.travelActive) {
        throw makeError('End your current travel before changing the bus plate number.', 409, 'TRAVEL_ACTIVE');
      }
      const plate = validatePlateNumber(plateNumber);
      const previous = profile.busPlateNumber;

      // Reserve the Bus Plate ID for this driver only. The Firestore
      // transaction aborts if another driver already owns the plate document.
      let reserved = false;
      try {
        reserved = await reserveFirebasePlate(instance, plate, user.uid);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!reserved) {
        throw makeError('That bus plate number is already registered to another driver.', 409, 'PLATE_TAKEN');
      }

      const now = fbNow();
      try {
        await Promise.all([
          instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
            busPlateNumber: plate,
            updatedAt: now
          }, { merge: true }),
          instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
            id: user.uid,
            driverName: profile.name,
            plateNumber: plate,
            travelActive: false,
            createdAt: now,
            updatedAt: now
          }, { merge: true })
        ]);
        // Keep the live JSON plate in sync when a live record already exists.
        try {
          await instance.dbMod.update(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), {
            driverName: profile.name,
            plateNumber: plate,
            updatedAt: now
          });
        } catch (liveError) {
          // No live record yet; it will be created when travel starts.
        }
      } catch (error) {
        if (previous !== plate) await releaseFirebasePlate(instance, plate, user.uid);
        throw firebaseError(error);
      }
      if (previous && previous !== plate) {
        await releaseFirebasePlate(instance, previous, user.uid);
      }
      return { ...profile, busPlateNumber: plate };
    },

    async setName(name) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      const nextName = validateName(name);
      const now = fbNow();
      try {
        await instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
          name: nextName,
          updatedAt: now
        }, { merge: true });
        if (profile.role === 'driver') {
          await Promise.all([
            instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
              driverName: nextName,
              updatedAt: now
            }, { merge: true }),
            instance.dbMod.update(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), {
              driverName: nextName,
              updatedAt: now
            }).catch(() => {
              // No live record yet; the next travel start writes the new name.
            })
          ]);
        }
      } catch (error) {
        throw firebaseError(error);
      }
      try {
        await instance.authMod.updateProfile(user, { displayName: nextName });
      } catch (profileError) {
        // Display name is optional; users/{uid} is the source of truth.
      }
      return { ...profile, name: nextName };
    },

    async setAgencyProfile(payload) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') {
        throw makeError('Only administrator accounts can set up the transportation agency.', 403, 'FORBIDDEN');
      }
      const agencyName = validateAgencyName(payload && payload.agencyName);
      const agencyLogo = validateAgencyLogo(payload && payload.agencyLogo);
      const now = fbNow();
      try {
        await instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
          agencyName,
          agencyLogo,
          updatedAt: now
        }, { merge: true });
      } catch (error) {
        throw firebaseError(error);
      }
      return { ...profile, agencyName, agencyLogo };
    },

    async setTravel(active, location) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'driver') throw makeError('Only bus driver accounts can do this.', 403, 'FORBIDDEN');
      const now = fbNow();

      if (active) {
        if (!profile.busPlateNumber) {
          throw makeError('Set your bus plate number before starting travel.', 409, 'PLATE_REQUIRED');
        }
        const fix = cleanLocation(location);
        if (!fix) throw makeError('A valid GPS location is required to start travel.', 400, 'INVALID_LOCATION');
        const liveRecord = {
          id: user.uid,
          driverName: profile.name,
          plateNumber: profile.busPlateNumber,
          travelActive: true,
          lat: fix.lat,
          lng: fix.lng,
          accuracy: fix.accuracy,
          speed: fix.speed,
          heading: fix.heading,
          startedAt: now,
          updatedAt: now
        };
        try {
          await Promise.all([
            instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
              travelActive: true,
              updatedAt: now
            }, { merge: true }),
            instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
              id: user.uid,
              driverName: profile.name,
              plateNumber: profile.busPlateNumber,
              travelActive: true,
              startedAt: now,
              updatedAt: now
            }, { merge: true }),
            instance.dbMod.set(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), liveRecord)
          ]);
        } catch (error) {
          // Roll back the durable flags and live record if any write failed.
          const rollbackAt = fbNow();
          await Promise.allSettled([
            instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
              travelActive: false,
              updatedAt: rollbackAt
            }, { merge: true }),
            instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
              travelActive: false,
              updatedAt: rollbackAt
            }, { merge: true }),
            instance.dbMod.update(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), {
              travelActive: false,
              updatedAt: rollbackAt
            })
          ]);
          throw firebaseError(error);
        }
        fbTravel = { uid: user.uid, active: true };
        setOnDisconnect(instance, user.uid, true);
        return { ...profile, travelActive: true };
      }

      try {
        await Promise.all([
          instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
            travelActive: false,
            updatedAt: now
          }, { merge: true }),
          instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', user.uid), {
            travelActive: false,
            updatedAt: now
          }, { merge: true }),
          instance.dbMod.update(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), {
            travelActive: false,
            updatedAt: now
          })
        ]);
      } catch (error) {
        throw firebaseError(error);
      }
      fbTravel = { uid: user.uid, active: false };
      setOnDisconnect(instance, user.uid, false);
      return { ...profile, travelActive: false };
    },

    async sendLocation(location) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      if (fbTravel.uid !== user.uid || !fbTravel.active) {
        throw makeError('Start travel before sharing your location.', 409, 'NOT_TRAVELING');
      }
      const fix = cleanLocation(location);
      try {
        // Live GPS JSON stays in Realtime Database for instant passenger
        // updates; Firestore keeps the durable profile and driver documents.
        await instance.dbMod.update(instance.dbMod.ref(instance.db, `liveDrivers/${user.uid}`), {
          lat: fix.lat,
          lng: fix.lng,
          accuracy: fix.accuracy,
          speed: fix.speed,
          heading: fix.heading,
          travelActive: true,
          updatedAt: fbNow()
        });
      } catch (error) {
        throw firebaseError(error);
      }
      if (fbOnDisconnectUid !== user.uid) setOnDisconnect(instance, user.uid, true);
    },

    async getBuses() {
      const drivers = await firebase.getDrivers();
      return activeBusesFromDrivers(drivers);
    },

    async getDrivers() {
      const instance = await loadFirebase();
      try {
        const [fsSnapshot, liveSnapshot, legacySnapshot] = await Promise.all([
          instance.fsMod.getDocs(instance.fsMod.collection(instance.fs, 'drivers')),
          instance.dbMod.get(instance.dbMod.ref(instance.db, 'liveDrivers')),
          instance.dbMod.get(instance.dbMod.ref(instance.db, 'drivers')).catch(() => null)
        ]);
        return mergeDrivers(
          firestoreDriversObject(fsSnapshot),
          liveSnapshot ? liveSnapshot.val() : null,
          legacySnapshot ? legacySnapshot.val() : null,
          fbNow()
        );
      } catch (error) {
        throw firebaseError(error);
      }
    },

    subscribeBuses(callback) {
      return firebase.subscribeDrivers((drivers) => {
        callback(activeBusesFromDrivers(drivers));
      });
    },

    subscribeDrivers(callback) {
      let cancelled = false;
      let unsubscribers = [];
      let fsDrivers = {};
      let liveDrivers = null;
      let legacyDrivers = null;

      const emit = () => {
        if (cancelled) return;
        try {
          callback(mergeDrivers(fsDrivers, liveDrivers, legacyDrivers, fbNow()));
        } catch (error) {
          // Ignore listener errors; polling keeps the list fresh.
        }
      };

      loadFirebase()
        .then((instance) => {
          if (cancelled) return;
          const unsubscribeFs = instance.fsMod.onSnapshot(
            instance.fsMod.collection(instance.fs, 'drivers'),
            (snapshot) => {
              fsDrivers = firestoreDriversObject(snapshot);
              emit();
            },
            (error) => {
              console.warn('[waypoint] Live Firestore driver subscription failed:', error && error.message);
            }
          );
          const unsubscribeLive = instance.dbMod.onValue(
            instance.dbMod.ref(instance.db, 'liveDrivers'),
            (snapshot) => {
              liveDrivers = snapshot.val();
              emit();
            },
            (error) => {
              console.warn('[waypoint] Live Realtime Database subscription failed:', error && error.message);
            }
          );
          const unsubscribeLegacy = instance.dbMod.onValue(
            instance.dbMod.ref(instance.db, 'drivers'),
            (snapshot) => {
              legacyDrivers = snapshot.val();
              emit();
            },
            () => {
              // Legacy directory is optional.
            }
          );
          unsubscribers = [unsubscribeFs, unsubscribeLive, unsubscribeLegacy];
        })
        .catch((error) => {
          console.warn('[waypoint] Live driver subscription failed:', error && error.message);
        });

      return () => {
        cancelled = true;
        unsubscribers.forEach((unsubscribe) => {
          try {
            unsubscribe();
          } catch (error) {
            // ignore
          }
        });
        unsubscribers = [];
      };
    }
  };

  /* ------------------------------------------------------------------------
     Server mode
     ------------------------------------------------------------------------ */

  // Fallback adapters do not keep a public driver directory, so every live
  // bus they know about is presented as an ON TRAVEL driver.
  function busToDriverStatus(bus) {
    return {
      id: String(bus.id),
      driverName: bus.driverName,
      plateNumber: bus.plateNumber,
      travelActive: true,
      updatedAt: Number(bus.updatedAt) || 0,
      lat: bus.lat,
      lng: bus.lng,
      accuracy: bus.accuracy,
      speed: bus.speed,
      heading: bus.heading
    };
  }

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
    async signInWithGoogle() {
      throw makeError('Google Sign-In is only available when Firebase is connected.', 0, 'UNAVAILABLE');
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
    async setName(name) {
      const data = await request('/profile', { method: 'POST', body: { name } });
      return data.user;
    },
    async setAgencyProfile(payload) {
      const data = await request('/admin/agency', {
        method: 'POST',
        body: {
          agencyName: payload && payload.agencyName,
          agencyLogo: payload && payload.agencyLogo
        }
      });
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
    },
    async getDrivers() {
      return (await server.getBuses()).map(busToDriverStatus);
    },
    subscribeDrivers(callback) {
      return server.subscribeBuses((buses) => callback(buses.map(busToDriverStatus)));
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
      travelActive: Boolean(user.travelActive),
      agencyName: profileAgencyName(user.agencyName),
      agencyLogo: profileAgencyLogo(user.agencyLogo)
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

  function localDriversSnapshot() {
    const buses = localBusesFresh();
    const users = readUsers();
    const now = Date.now();
    return users
      .filter((user) => user && user.role === 'driver' && user.busPlateNumber)
      .map((user) => {
        const bus = buses[user.id];
        const fresh = Boolean(
          bus &&
          bus.active === true &&
          Number.isFinite(Number(bus.updatedAt)) &&
          now - Number(bus.updatedAt) <= BUS_STALE_MS
        );
        const active = user.travelActive === true && fresh;
        return {
          id: user.id,
          driverName: user.name,
          plateNumber: user.busPlateNumber,
          travelActive: active,
          updatedAt: (bus && Number(bus.updatedAt)) || Number(user.updatedAt) || 0,
          lat: active ? bus.lat : null,
          lng: active ? bus.lng : null,
          accuracy: active ? bus.accuracy : null,
          speed: active ? bus.speed : null,
          heading: active ? bus.heading : null
        };
      })
      .sort((a, b) => {
        if (a.travelActive !== b.travelActive) return a.travelActive ? -1 : 1;
        if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
        return a.plateNumber.localeCompare(b.plateNumber);
      });
  }

  function deliverLocal() {
    const buses = activeLocalBuses();
    const drivers = localDriversSnapshot();
    localBusListeners.forEach((callback) => {
      try {
        callback(buses);
      } catch (error) {
        // ignore listener errors
      }
    });
    localDriverListeners.forEach((callback) => {
      try {
        callback(drivers);
      } catch (error) {
        // ignore listener errors
      }
    });
  }

  // Notify listeners in this tab and signal other tabs; receivers only
  // re-read storage and never rebroadcast, so there is no message loop.
  function notifyLocal() {
    if (channel) {
      try {
        channel.postMessage({ type: 'update', at: Date.now() });
      } catch (error) {
        // ignore
      }
    }
    deliverLocal();
  }

  function saveLocalBuses(buses) {
    writeJson(LOCAL_BUSES_KEY, buses);
    notifyLocal();
  }

  function initLocal() {
    if (!channel && typeof BroadcastChannel === 'function') {
      try {
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.addEventListener('message', (event) => {
          if (!event.data || event.data.type === 'update' || event.data.type === 'buses') deliverLocal();
        });
      } catch (error) {
        channel = null;
      }
    }
    if (!localStorageBound) {
      localStorageBound = true;
      window.addEventListener('storage', (event) => {
        if (event.key === LOCAL_BUSES_KEY || event.key === LOCAL_USERS_KEY) deliverLocal();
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
        agencyName: null,
        agencyLogo: null,
        createdAt: Date.now()
      };
      users.push(user);
      writeUsers(users);
      setLocalSession(user.id);
      notifyLocal();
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
    async signInWithGoogle() {
      throw makeError('Google Sign-In is only available when Firebase is connected.', 0, 'UNAVAILABLE');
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
      notifyLocal();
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
      stored.updatedAt = Date.now();
      writeUsers(users);
      notifyLocal();
      return publicUser(stored);
    },
    async setName(name) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      const nextName = validateName(name);
      const users = readUsers();
      const stored = users.find((item) => item.id === user.id);
      if (!stored) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      stored.name = nextName;
      stored.updatedAt = Date.now();
      writeUsers(users);
      const buses = localBusesFresh();
      if (buses[stored.id]) {
        buses[stored.id].driverName = nextName;
        saveLocalBuses(buses);
      } else {
        notifyLocal();
      }
      return publicUser(stored);
    },
    async setAgencyProfile(payload) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') {
        throw makeError('Only administrator accounts can set up the transportation agency.', 403, 'FORBIDDEN');
      }
      const agencyName = validateAgencyName(payload && payload.agencyName);
      const agencyLogo = validateAgencyLogo(payload && payload.agencyLogo);
      const users = readUsers();
      const stored = users.find((item) => item.id === user.id);
      if (!stored) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      stored.agencyName = agencyName;
      stored.agencyLogo = agencyLogo;
      stored.updatedAt = Date.now();
      writeUsers(users);
      notifyLocal();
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
      localBusListeners.add(callback);
      return () => localBusListeners.delete(callback);
    },
    async getDrivers() {
      initLocal();
      return localDriversSnapshot();
    },
    subscribeDrivers(callback) {
      initLocal();
      localDriverListeners.add(callback);
      return () => localDriverListeners.delete(callback);
    }
  };

  /* ------------------------------------------------------------------------
     Public adapter
     ------------------------------------------------------------------------ */

  async function detectMode() {
    if (mode) return mode;

    // 1. Firebase (when assets/js/firebase-config.js provides a project config).
    if (firebaseConfig()) {
      try {
        await loadFirebase();
        mode = 'firebase';
        return mode;
      } catch (error) {
        console.warn('[waypoint] Firebase could not be initialised, falling back:', error && error.message);
        fb = null;
        fbReady = null;
      }
    }

    // 2. Bundled Node API server (server.js).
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
    if (mode === 'firebase') return firebase;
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
    signInWithGoogle: (...args) => active().signInWithGoogle(...args),
    logout: (...args) => active().logout(...args),
    setBusPlate: (...args) => active().setBusPlate(...args),
    setName: (...args) => active().setName(...args),
    setAgencyProfile: (...args) => active().setAgencyProfile(...args),
    setTravel: (...args) => active().setTravel(...args),
    sendLocation: (...args) => active().sendLocation(...args),
    getBuses: (...args) => active().getBuses(...args),
    subscribeBuses: (...args) => active().subscribeBuses(...args),
    getDrivers: (...args) => active().getDrivers(...args),
    subscribeDrivers: (...args) => active().subscribeDrivers(...args),
    normalizeEmail,
    normalizePlate,
    isFirebaseConfigured: () => Boolean(firebaseConfig())
  };
})();

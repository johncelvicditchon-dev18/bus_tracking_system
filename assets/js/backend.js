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

  function normalizeAgencyApprovalStatus(value) {
    return value === 'pending' || value === 'approved' || value === 'rejected' ? value : 'none';
  }

  function profileTimestamp(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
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

  function publicAgencyRecord(id, data) {
    const source = data && typeof data === 'object' ? data : {};
    return {
      id: String(source.id || id || '').trim(),
      agencyName: profileAgencyName(source.agencyName),
      agencyLogo: profileAgencyLogo(source.agencyLogo)
    };
  }

  function publicDriverApplication(id, data) {
    const source = data && typeof data === 'object' ? data : {};
    return {
      id: String(source.driverId || source.id || id || '').trim(),
      name: String(source.driverName || source.name || 'Unknown driver'),
      email: String(source.email || ''),
      busPlateNumber: source.plateNumber || source.busPlateNumber || null,
      travelActive: Boolean(source.travelActive),
      agencyId: source.agencyId ? String(source.agencyId) : null,
      agencyName: profileAgencyName(source.agencyName),
      agencyApprovalStatus: normalizeAgencyApprovalStatus(source.status || source.agencyApprovalStatus),
      agencyRequestedAt: profileTimestamp(source.requestedAt || source.agencyRequestedAt),
      agencyReviewedAt: profileTimestamp(source.reviewedAt || source.agencyReviewedAt),
      updatedAt: Number(source.updatedAt) || 0
    };
  }

  function publicAdminMember(id, data, agencyId) {
    const source = data && typeof data === 'object' ? data : {};
    const key = String(id || '').trim();
    return {
      id: key,
      name: String(source.name || 'Unknown administrator'),
      email: String(source.email || ''),
      isOwner: Boolean(agencyId) && key === String(agencyId),
      agencyApprovalStatus: normalizeAgencyApprovalStatus(source.agencyApprovalStatus),
      agencyRequestedAt: profileTimestamp(source.agencyRequestedAt),
      agencyReviewedAt: profileTimestamp(source.agencyReviewedAt),
      updatedAt: Number(source.updatedAt) || 0
    };
  }

  function normalizeAdminAgencyChoice(value) {
    const id = String(value || '').trim();
    if (!id || id.toLowerCase() === 'new') return null;
    return id;
  }

  async function resolveFirebaseAdminAgency(instance, role, requestedAgencyId) {
    if (role !== 'admin') return null;
    const agencyId = normalizeAdminAgencyChoice(requestedAgencyId);
    if (!agencyId) return null;
    let snapshot;
    try {
      snapshot = await instance.fsMod.getDoc(firestoreDoc(instance, 'agencies', agencyId));
    } catch (error) {
      throw firebaseError(error);
    }
    const agency = snapshot.exists() ? publicAgencyRecord(agencyId, snapshot.data()) : null;
    if (!agency || !agency.agencyName) {
      throw makeError('That transportation agency is no longer available. Choose NEW AGENCY to create one.', 404, 'AGENCY_NOT_FOUND');
    }
    return agency;
  }

  async function withFirebaseAdminAgency(instance, profile) {
    if (!profile || profile.role !== 'admin') return profile;
    const agencyId = profile.agencyId || profile.id;
    if (!profile.agencyName && !profile.agencyLogo) return profile;
    try {
      const ref = firestoreDoc(instance, 'agencies', agencyId);
      const snapshot = await instance.fsMod.getDoc(ref);
      if (snapshot.exists()) {
        const agency = publicAgencyRecord(agencyId, snapshot.data());
        if (agency.agencyName) {
          const changed = agency.agencyName !== profile.agencyName
            || (agency.agencyLogo || null) !== (profile.agencyLogo || null)
            || profile.agencyId !== agencyId;
          if (changed) {
            try {
              await instance.fsMod.setDoc(firestoreDoc(instance, 'users', profile.id), {
                agencyId,
                agencyName: agency.agencyName,
                agencyLogo: agency.agencyLogo,
                updatedAt: fbNow()
              }, { merge: true });
            } catch (error) {
              // Refreshing this admin's snapshot is best-effort.
            }
          }
          return {
            ...profile,
            agencyId,
            agencyName: agency.agencyName,
            agencyLogo: agency.agencyLogo
          };
        }
      }
      // Legacy owner-admin profile saved before the agency directory existed.
      if ((!profile.agencyId || profile.agencyId === profile.id) && profile.agencyName) {
        try {
          await instance.fsMod.setDoc(ref, {
            id: agencyId,
            agencyName: profile.agencyName,
            agencyLogo: profile.agencyLogo || null,
            adminName: profile.name,
            updatedAt: fbNow()
          }, { merge: true });
        } catch (error) {
          // Directory sync is best-effort; saving the profile still works.
        }
        return { ...profile, agencyId };
      }
    } catch (error) {
      // Keep using the profile snapshot when the directory cannot be read.
    }
    return profile.agencyName && !profile.agencyId ? { ...profile, agencyId: profile.id } : profile;
  }

  async function readFirebaseDriverAgency(instance, uid) {
    try {
      const snapshot = await instance.fsMod.getDoc(firestoreDoc(instance, 'agencyDrivers', uid));
      if (!snapshot.exists()) return null;
      const data = snapshot.data() || {};
      const agencyId = data.agencyId ? String(data.agencyId) : null;
      let agencyName = profileAgencyName(data.agencyName);
      let agencyLogo = profileAgencyLogo(data.agencyLogo);
      if (agencyId) {
        try {
          const agencySnapshot = await instance.fsMod.getDoc(firestoreDoc(instance, 'agencies', agencyId));
          if (agencySnapshot.exists()) {
            const agency = publicAgencyRecord(agencyId, agencySnapshot.data());
            if (agency.agencyName) {
              agencyName = agency.agencyName;
              agencyLogo = agency.agencyLogo;
            }
          }
        } catch (error) {
          // Keep the snapshot stored on the driver request.
        }
      }
      return {
        agencyId,
        agencyName,
        agencyLogo,
        agencyApprovalStatus: normalizeAgencyApprovalStatus(data.status),
        agencyRequestedAt: profileTimestamp(data.requestedAt),
        agencyReviewedAt: profileTimestamp(data.reviewedAt)
      };
    } catch (error) {
      return null;
    }
  }

  async function withFirebaseDriverAgency(instance, profile) {
    if (!profile || profile.role !== 'driver') return profile;
    const agency = await readFirebaseDriverAgency(instance, profile.id);
    if (!agency) {
      return {
        ...profile,
        agencyId: null,
        agencyName: null,
        agencyLogo: null,
        agencyApprovalStatus: 'none',
        agencyRequestedAt: null,
        agencyReviewedAt: null
      };
    }
    return { ...profile, ...agency };
  }

  function assertFirebaseAgencyApproved(agency) {
    if (!agency || !agency.agencyId || agency.agencyApprovalStatus === 'none') {
      throw makeError('Select a transportation agency and wait for approval before switching ON TRAVEL.', 409, 'AGENCY_REQUIRED');
    }
    if (!agency.agencyName) {
      throw makeError('Your selected transportation agency is no longer available. Choose another agency and wait for approval.', 409, 'AGENCY_UNAVAILABLE');
    }
    if (agency.agencyApprovalStatus === 'pending') {
      throw makeError(`${agency.agencyName} has not approved your driver request yet. ON TRAVEL stays locked until your agency approves you.`, 409, 'AGENCY_PENDING');
    }
    if (agency.agencyApprovalStatus === 'rejected') {
      throw makeError(`${agency.agencyName} rejected your driver request. Choose another agency or request approval again.`, 409, 'AGENCY_REJECTED');
    }
  }

  async function updateFirebaseDriverApplication(instance, uid, patch) {
    try {
      const ref = firestoreDoc(instance, 'agencyDrivers', uid);
      const snapshot = await instance.fsMod.getDoc(ref);
      if (!snapshot.exists()) return;
      await instance.fsMod.setDoc(ref, { ...patch, updatedAt: fbNow() }, { merge: true });
    } catch (error) {
      // Keeping the admin directory's copy fresh is best-effort.
    }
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
      agencyId: profile.agencyId || null,
      agencyName: profile.agencyName || null,
      agencyLogo: profile.agencyLogo || null,
      agencyApprovalStatus: 'none',
      agencyRequestedAt: null,
      agencyReviewedAt: null,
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
    const role = data && data.role === 'driver' ? 'driver' : (data && data.role === 'admin' ? 'admin' : 'passenger');
    const rawAgencyId = (data && (data.agencyId || data.agencyRequestId)) || null;
    const agencyName = profileAgencyName(data && data.agencyName);
    const agencyId = role === 'admin'
      ? (rawAgencyId || (agencyName ? user.uid : null))
      : (role === 'driver' ? rawAgencyId : null);
    return {
      id: user.uid,
      name: String((data && data.name) || fallbackName).trim() || 'Passenger',
      email,
      role,
      busPlateNumber: (data && data.busPlateNumber) || null,
      travelActive: Boolean(data && data.travelActive),
      agencyId,
      agencyName,
      agencyLogo: profileAgencyLogo(data && data.agencyLogo),
      agencyApprovalStatus: normalizeAgencyApprovalStatus(data && data.agencyApprovalStatus),
      agencyRequestedAt: profileTimestamp(data && data.agencyRequestedAt),
      agencyReviewedAt: profileTimestamp(data && data.agencyReviewedAt)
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
      if (existing.role === 'admin') {
        return withFirebaseAdminAgency(instance, existing);
      }
      if (existing.role === 'driver') {
        return withFirebaseDriverAgency(instance, existing);
      }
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
      agencyId: null,
      agencyName: null,
      agencyLogo: null,
      agencyApprovalStatus: 'none',
      agencyRequestedAt: null,
      agencyReviewedAt: null,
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
      const chosenAgency = await resolveFirebaseAdminAgency(instance, role, payload && payload.agencyId);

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
        agencyId: chosenAgency ? chosenAgency.id : null,
        agencyName: chosenAgency ? chosenAgency.agencyName : null,
        agencyLogo: chosenAgency ? chosenAgency.agencyLogo : null,
        agencyApprovalStatus: chosenAgency ? 'pending' : 'none',
        agencyRequestedAt: chosenAgency ? now : null,
        agencyReviewedAt: null,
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
        return await ensureProfile(instance, user);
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
      let chosenAgency = null;
      try {
        chosenAgency = await resolveFirebaseAdminAgency(instance, role, requested.agencyId);
      } catch (error) {
        await abandon();
        throw error;
      }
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
        agencyId: chosenAgency ? chosenAgency.id : null,
        agencyName: chosenAgency ? chosenAgency.agencyName : null,
        agencyLogo: chosenAgency ? chosenAgency.agencyLogo : null,
        agencyApprovalStatus: chosenAgency ? 'pending' : 'none',
        agencyRequestedAt: chosenAgency ? now : null,
        agencyReviewedAt: null,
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
      await updateFirebaseDriverApplication(instance, user.uid, { driverName: profile.name, plateNumber: plate });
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
      if (profile.role === 'driver') {
        await updateFirebaseDriverApplication(instance, user.uid, { driverName: nextName });
      }
      return { ...profile, name: nextName };
    },

    async changePassword(payload) {
      const instance = await loadFirebase();
      const fbUser = requireFirebaseUser(instance);
      const currentPassword = String((payload && payload.currentPassword) || '');
      const newPassword = String((payload && payload.newPassword) || '');
      if (!currentPassword) throw makeError('Enter your current password.', 400, 'INVALID_PASSWORD');
      validatePassword(newPassword, { strict: true });
      const hasPasswordProvider = (fbUser.providerData || []).some((entry) => entry && entry.providerId === 'password');
      if (!hasPasswordProvider) {
        throw makeError('This account signs in with Google. Change your password from your Google Account settings instead.', 400, 'GOOGLE_ACCOUNT');
      }
      try {
        const credential = instance.authMod.EmailAuthProvider.credential(fbUser.email, currentPassword);
        await instance.authMod.reauthenticateWithCredential(fbUser, credential);
        await instance.authMod.updatePassword(fbUser, newPassword);
      } catch (error) {
        const rawCode = String((error && error.code) || '');
        const rawMessage = String((error && error.message) || '');
        if (/requires-recent-login/i.test(rawCode) || /requires-recent-login/i.test(rawMessage)) {
          throw makeError('For security, sign out and sign in again, then change your password.', 401, 'RECENT_LOGIN_REQUIRED');
        }
        if (/invalid-credential|wrong-password|invalid-login-credentials/i.test(rawCode)) {
          throw makeError('Your current password is incorrect.', 401, 'INVALID_CREDENTIALS');
        }
        throw firebaseError(error);
      }
      return true;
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
      const agencyId = profile.agencyId || user.uid;
      const now = fbNow();
      try {
        await Promise.all([
          instance.fsMod.setDoc(firestoreDoc(instance, 'users', user.uid), {
            agencyId,
            agencyName,
            agencyLogo,
            updatedAt: now
          }, { merge: true }),
          instance.fsMod.setDoc(firestoreDoc(instance, 'agencies', agencyId), {
            id: agencyId,
            agencyName,
            agencyLogo,
            adminName: profile.name,
            updatedAt: now
          }, { merge: true })
        ]);
      } catch (error) {
        throw firebaseError(error);
      }
      // Keep the agency snapshot on linked drivers current for their dashboard.
      try {
        const snapshot = await instance.fsMod.getDocs(instance.fsMod.query(
          instance.fsMod.collection(instance.fs, 'agencyDrivers'),
          instance.fsMod.where('agencyId', '==', agencyId)
        ));
        await Promise.all(snapshot.docs.map((docSnap) => instance.fsMod.setDoc(docSnap.ref, {
          agencyName,
          agencyLogo,
          updatedAt: now
        }, { merge: true })).map((pending) => pending.catch(() => {})));
      } catch (error) {
        // Driver directories refresh from agencies/{agencyId} when loaded.
      }
      return { ...profile, agencyId, agencyName, agencyLogo };
    },

    async getAgencies() {
      const instance = await loadFirebase();
      try {
        const snapshot = await instance.fsMod.getDocs(instance.fsMod.collection(instance.fs, 'agencies'));
        const agencies = [];
        snapshot.forEach((docSnap) => {
          const agency = publicAgencyRecord(docSnap.id, docSnap.data());
          if (agency.agencyName) agencies.push(agency);
        });
        return agencies.sort((a, b) => a.agencyName.localeCompare(b.agencyName));
      } catch (error) {
        throw firebaseError(error);
      }
    },

    async setDriverAgency(agencyId) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'driver') throw makeError('Only bus driver accounts can choose a transportation agency.', 403, 'FORBIDDEN');
      if (profile.travelActive) {
        throw makeError('Switch OFF TRAVEL before changing your transportation agency.', 409, 'TRAVEL_ACTIVE');
      }
      const id = String(agencyId || '').trim();
      if (!id) throw makeError('Select a transportation agency.', 400, 'INVALID_AGENCY');
      let agencySnapshot;
      try {
        agencySnapshot = await instance.fsMod.getDoc(firestoreDoc(instance, 'agencies', id));
      } catch (error) {
        throw firebaseError(error);
      }
      const agency = agencySnapshot.exists() ? publicAgencyRecord(id, agencySnapshot.data()) : null;
      if (!agency || !agency.agencyName) {
        throw makeError('That transportation agency is not available. Choose another agency.', 404, 'AGENCY_NOT_FOUND');
      }
      const sameAgency = profile.agencyId === id;
      const status = normalizeAgencyApprovalStatus(profile.agencyApprovalStatus);
      const keepApproval = sameAgency && (status === 'approved' || status === 'pending');
      const now = fbNow();
      const record = {
        driverId: user.uid,
        agencyId: id,
        agencyName: agency.agencyName,
        agencyLogo: agency.agencyLogo,
        driverName: profile.name,
        email: profile.email,
        plateNumber: profile.busPlateNumber || null,
        travelActive: Boolean(profile.travelActive),
        status: keepApproval ? status : 'pending',
        requestedAt: keepApproval && profile.agencyRequestedAt ? profile.agencyRequestedAt : now,
        reviewedAt: keepApproval && status === 'approved' ? (profile.agencyReviewedAt || now) : null,
        updatedAt: now
      };
      try {
        await instance.fsMod.setDoc(firestoreDoc(instance, 'agencyDrivers', user.uid), record);
      } catch (error) {
        throw firebaseError(error);
      }
      return {
        ...profile,
        agencyId: id,
        agencyName: agency.agencyName,
        agencyLogo: agency.agencyLogo,
        agencyApprovalStatus: record.status,
        agencyRequestedAt: record.requestedAt,
        agencyReviewedAt: record.reviewedAt
      };
    },

    async getAgencyDrivers() {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can review drivers.', 403, 'FORBIDDEN');
      const agencyId = profile.agencyId || user.uid;
      try {
        const snapshot = await instance.fsMod.getDocs(instance.fsMod.query(
          instance.fsMod.collection(instance.fs, 'agencyDrivers'),
          instance.fsMod.where('agencyId', '==', agencyId)
        ));
        const drivers = [];
        snapshot.forEach((docSnap) => {
          drivers.push(publicDriverApplication(docSnap.id, docSnap.data()));
        });
        return drivers.sort((a, b) => {
          const aPending = a.agencyApprovalStatus === 'pending' ? 0 : 1;
          const bPending = b.agencyApprovalStatus === 'pending' ? 0 : 1;
          if (aPending !== bPending) return aPending - bPending;
          return (b.agencyRequestedAt || 0) - (a.agencyRequestedAt || 0);
        });
      } catch (error) {
        throw firebaseError(error);
      }
    },

    async reviewDriverAgency(driverId, decision) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can review drivers.', 403, 'FORBIDDEN');
      const id = String(driverId || '').trim();
      if (!id) throw makeError('Choose a driver request to review.', 400, 'INVALID_DRIVER');
      if (decision !== 'approved' && decision !== 'rejected') {
        throw makeError('Choose whether to approve or reject this driver.', 400, 'INVALID_DECISION');
      }
      if (!profile.agencyName) {
        throw makeError('Save your transportation agency name before reviewing driver requests.', 409, 'AGENCY_PROFILE_REQUIRED');
      }
      const agencyId = profile.agencyId || user.uid;
      const ref = firestoreDoc(instance, 'agencyDrivers', id);
      let snapshot;
      try {
        snapshot = await instance.fsMod.getDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!snapshot.exists() || !snapshot.data() || snapshot.data().agencyId !== agencyId) {
        throw makeError('Driver request not found for your agency.', 404, 'DRIVER_NOT_FOUND');
      }
      const now = fbNow();
      const existing = snapshot.data();
      const patch = {
        status: decision,
        reviewedAt: now,
        updatedAt: now
      };
      if (decision === 'rejected') patch.travelActive = false;
      try {
        await instance.fsMod.setDoc(ref, patch, { merge: true });
      } catch (error) {
        throw firebaseError(error);
      }
      return publicDriverApplication(id, { ...existing, ...patch });
    },

    async updateAgencyDriver(driverId, payload) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can update drivers.', 403, 'FORBIDDEN');
      const id = String(driverId || '').trim();
      if (!id) throw makeError('Choose a driver to edit.', 400, 'INVALID_DRIVER');
      if (!profile.agencyName) {
        throw makeError('Save your transportation agency name before updating driver details.', 409, 'AGENCY_PROFILE_REQUIRED');
      }
      const agencyId = profile.agencyId || user.uid;
      const ref = firestoreDoc(instance, 'agencyDrivers', id);
      let snapshot;
      try {
        snapshot = await instance.fsMod.getDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!snapshot.exists() || !snapshot.data() || snapshot.data().agencyId !== agencyId) {
        throw makeError('Driver request not found for your agency.', 404, 'DRIVER_NOT_FOUND');
      }
      const existing = snapshot.data();
      const name = validateName(payload && payload.name);
      const hasPlate = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'busPlateNumber'));
      const previousPlate = existing.plateNumber ? String(existing.plateNumber) : null;
      let nextPlate = previousPlate;
      if (hasPlate) {
        const rawPlate = payload.busPlateNumber;
        nextPlate = rawPlate === null || rawPlate === undefined || String(rawPlate).trim() === ''
          ? null
          : validatePlateNumber(rawPlate);
      }
      const plateChanged = nextPlate !== previousPlate;
      if (plateChanged && existing.travelActive === true) {
        throw makeError("Switch OFF TRAVEL before changing this driver's bus plate number.", 409, 'TRAVEL_ACTIVE');
      }
      if (plateChanged && nextPlate) {
        let reserved = false;
        try {
          reserved = await reserveFirebasePlate(instance, nextPlate, id);
        } catch (error) {
          throw firebaseError(error);
        }
        if (!reserved) {
          throw makeError('That bus plate number is already registered to another driver.', 409, 'PLATE_TAKEN');
        }
      }
      const now = fbNow();
      const patch = { driverName: name, plateNumber: nextPlate, updatedAt: now };
      try {
        await Promise.all([
          instance.fsMod.setDoc(firestoreDoc(instance, 'users', id), {
            name,
            busPlateNumber: nextPlate,
            updatedAt: now
          }, { merge: true }),
          instance.fsMod.setDoc(firestoreDoc(instance, 'drivers', id), patch, { merge: true }),
          instance.fsMod.setDoc(ref, patch, { merge: true })
        ]);
      } catch (error) {
        if (plateChanged && nextPlate) await releaseFirebasePlate(instance, nextPlate, id);
        throw firebaseError(error);
      }
      if (plateChanged && previousPlate) await releaseFirebasePlate(instance, previousPlate, id);
      return publicDriverApplication(id, { ...existing, ...patch });
    },

    async deleteAgencyDriver(driverId) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can remove drivers.', 403, 'FORBIDDEN');
      const id = String(driverId || '').trim();
      if (!id) throw makeError('Choose a driver to remove.', 400, 'INVALID_DRIVER');
      const agencyId = profile.agencyId || user.uid;
      const ref = firestoreDoc(instance, 'agencyDrivers', id);
      let snapshot;
      try {
        snapshot = await instance.fsMod.getDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!snapshot.exists() || !snapshot.data() || snapshot.data().agencyId !== agencyId) {
        throw makeError('Driver request not found for your agency.', 404, 'DRIVER_NOT_FOUND');
      }
      const existing = snapshot.data();
      try {
        await instance.fsMod.deleteDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      return { ...publicDriverApplication(id, existing), removed: true };
    },

    async getAgencyAdmins() {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can view agency members.', 403, 'FORBIDDEN');
      const agencyId = profile.agencyId || user.uid;
      try {
        const snapshot = await instance.fsMod.getDocs(instance.fsMod.query(
          instance.fsMod.collection(instance.fs, 'users'),
          instance.fsMod.where('role', '==', 'admin'),
          instance.fsMod.where('agencyId', '==', agencyId)
        ));
        const members = [];
        snapshot.forEach((docSnap) => {
          // Every administrator of the agency is listed; the signed-in
          // account's own row is disabled in the dashboard.
          members.push(publicAdminMember(docSnap.id, docSnap.data(), agencyId));
        });
        return members;
      } catch (error) {
        throw firebaseError(error);
      }
    },

    async reviewAgencyAdmin(memberId, decision) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can review members.', 403, 'FORBIDDEN');
      const id = String(memberId || '').trim();
      if (!id) throw makeError('Choose an administrator to review.', 400, 'INVALID_MEMBER');
      if (id === user.uid) throw makeError('You cannot review your own account.', 400, 'INVALID_MEMBER');
      if (decision !== 'approved' && decision !== 'rejected') {
        throw makeError('Choose whether to approve or decline this administrator.', 400, 'INVALID_DECISION');
      }
      const agencyId = profile.agencyId || user.uid;
      const ref = firestoreDoc(instance, 'users', id);
      let snapshot;
      try {
        snapshot = await instance.fsMod.getDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!snapshot.exists() || !snapshot.data()
        || snapshot.data().role !== 'admin' || snapshot.data().agencyId !== agencyId) {
        throw makeError('Administrator not found for your agency.', 404, 'MEMBER_NOT_FOUND');
      }
      if (id === agencyId) {
        throw makeError('The agency owner account cannot be changed here.', 403, 'OWNER_PROTECTED');
      }
      const existing = snapshot.data();
      const now = fbNow();
      const patch = decision === 'approved'
        ? { agencyApprovalStatus: 'approved', agencyReviewedAt: now, updatedAt: now }
        : {
            agencyId: null,
            agencyName: null,
            agencyLogo: null,
            agencyApprovalStatus: 'none',
            agencyRequestedAt: null,
            agencyReviewedAt: null,
            updatedAt: now
          };
      try {
        await instance.fsMod.setDoc(ref, patch, { merge: true });
      } catch (error) {
        throw firebaseError(error);
      }
      return publicAdminMember(id, { ...existing, ...patch }, agencyId);
    },

    async updateAgencyAdmin(memberId, payload) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can update members.', 403, 'FORBIDDEN');
      const id = String(memberId || '').trim();
      if (!id) throw makeError('Choose an administrator to edit.', 400, 'INVALID_MEMBER');
      if (id === user.uid) throw makeError('Use the profile popup to edit your own account.', 400, 'INVALID_MEMBER');
      const agencyId = profile.agencyId || user.uid;
      const ref = firestoreDoc(instance, 'users', id);
      let snapshot;
      try {
        snapshot = await instance.fsMod.getDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!snapshot.exists() || !snapshot.data()
        || snapshot.data().role !== 'admin' || snapshot.data().agencyId !== agencyId) {
        throw makeError('Administrator not found for your agency.', 404, 'MEMBER_NOT_FOUND');
      }
      if (id === agencyId) {
        throw makeError('The agency owner account cannot be changed here.', 403, 'OWNER_PROTECTED');
      }
      const existing = snapshot.data();
      const name = validateName(payload && payload.name);
      const now = fbNow();
      const patch = { name, updatedAt: now };
      try {
        await instance.fsMod.setDoc(ref, patch, { merge: true });
      } catch (error) {
        throw firebaseError(error);
      }
      return publicAdminMember(id, { ...existing, ...patch }, agencyId);
    },

    async deleteAgencyAdmin(memberId) {
      const instance = await loadFirebase();
      const user = requireFirebaseUser(instance);
      let profile;
      try {
        profile = await ensureProfile(instance, user);
      } catch (error) {
        throw firebaseError(error);
      }
      if (profile.role !== 'admin') throw makeError('Only administrator accounts can remove members.', 403, 'FORBIDDEN');
      const id = String(memberId || '').trim();
      if (!id) throw makeError('Choose an administrator to remove.', 400, 'INVALID_MEMBER');
      if (id === user.uid) throw makeError('You cannot remove your own account.', 400, 'INVALID_MEMBER');
      const agencyId = profile.agencyId || user.uid;
      const ref = firestoreDoc(instance, 'users', id);
      let snapshot;
      try {
        snapshot = await instance.fsMod.getDoc(ref);
      } catch (error) {
        throw firebaseError(error);
      }
      if (!snapshot.exists() || !snapshot.data()
        || snapshot.data().role !== 'admin' || snapshot.data().agencyId !== agencyId) {
        throw makeError('Administrator not found for your agency.', 404, 'MEMBER_NOT_FOUND');
      }
      if (id === agencyId) {
        throw makeError('The agency owner account cannot be changed here.', 403, 'OWNER_PROTECTED');
      }
      const existing = snapshot.data();
      const now = fbNow();
      const patch = {
        agencyId: null,
        agencyName: null,
        agencyLogo: null,
        agencyApprovalStatus: 'none',
        agencyRequestedAt: null,
        agencyReviewedAt: null,
        updatedAt: now
      };
      try {
        await instance.fsMod.setDoc(ref, patch, { merge: true });
      } catch (error) {
        throw firebaseError(error);
      }
      return { ...publicAdminMember(id, { ...existing, ...patch }, agencyId), removed: true };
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
        const agency = await readFirebaseDriverAgency(instance, user.uid);
        assertFirebaseAgencyApproved(agency);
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
          await updateFirebaseDriverApplication(instance, user.uid, { travelActive: true, plateNumber: profile.busPlateNumber });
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
      await updateFirebaseDriverApplication(instance, user.uid, { travelActive: false });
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
      const agency = await readFirebaseDriverAgency(instance, user.uid);
      try {
        assertFirebaseAgencyApproved(agency);
      } catch (error) {
        // Approval was revoked or the agency became unavailable: stop sharing
        // immediately so passengers do not keep seeing an unapproved bus.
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
        await updateFirebaseDriverApplication(instance, user.uid, { travelActive: false });
        fbTravel = { uid: user.uid, active: false };
        setOnDisconnect(instance, user.uid, false);
        throw error;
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
    async changePassword(payload) {
      await request('/profile/password', {
        method: 'POST',
        body: {
          currentPassword: payload && payload.currentPassword,
          newPassword: payload && payload.newPassword
        }
      });
      return true;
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
    async getAgencies() {
      const data = await request('/agencies');
      return Array.isArray(data.agencies) ? data.agencies : [];
    },
    async setDriverAgency(agencyId) {
      const data = await request('/driver/agency', { method: 'POST', body: { agencyId } });
      return data.user;
    },
    async getAgencyDrivers() {
      const data = await request('/admin/drivers');
      return Array.isArray(data.drivers) ? data.drivers : [];
    },
    async reviewDriverAgency(driverId, decision) {
      const data = await request('/admin/drivers/approval', {
        method: 'POST',
        body: { driverId, decision }
      });
      return data.driver;
    },
    async updateAgencyDriver(driverId, payload) {
      const body = { driverId, name: payload && payload.name };
      if (payload && Object.prototype.hasOwnProperty.call(payload, 'busPlateNumber')) {
        body.busPlateNumber = payload.busPlateNumber;
      }
      const data = await request('/admin/drivers/update', {
        method: 'POST',
        body
      });
      return data.driver;
    },
    async deleteAgencyDriver(driverId) {
      const data = await request('/admin/drivers/delete', {
        method: 'POST',
        body: { driverId }
      });
      return data.driver;
    },
    async getAgencyAdmins() {
      const data = await request('/admin/members');
      return Array.isArray(data.members) ? data.members : [];
    },
    async reviewAgencyAdmin(memberId, decision) {
      const data = await request('/admin/members/approval', {
        method: 'POST',
        body: { memberId, decision }
      });
      return data.member;
    },
    async updateAgencyAdmin(memberId, payload) {
      const data = await request('/admin/members/update', {
        method: 'POST',
        body: { memberId, name: payload && payload.name }
      });
      return data.member;
    },
    async deleteAgencyAdmin(memberId) {
      const data = await request('/admin/members/delete', {
        method: 'POST',
        body: { memberId }
      });
      return data.member;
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

  function adminAgencyId(admin) {
    if (!admin || admin.role !== 'admin') return null;
    return admin.agencyId || admin.id || null;
  }

  function publicUser(user) {
    const isDriver = user.role === 'driver';
    const isAdmin = user.role === 'admin';
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      busPlateNumber: user.busPlateNumber || null,
      travelActive: Boolean(user.travelActive),
      agencyId: isDriver
        ? (user.agencyId || null)
        : (isAdmin ? (user.agencyId || (profileAgencyName(user.agencyName) ? user.id : null)) : null),
      agencyName: profileAgencyName(user.agencyName),
      agencyLogo: profileAgencyLogo(user.agencyLogo),
      agencyApprovalStatus: isDriver ? normalizeAgencyApprovalStatus(user.agencyApprovalStatus) : 'none',
      agencyRequestedAt: isDriver ? profileTimestamp(user.agencyRequestedAt) : null,
      agencyReviewedAt: isDriver ? profileTimestamp(user.agencyReviewedAt) : null
    };
  }

  function localAgencyRecord(admin) {
    return {
      id: adminAgencyId(admin),
      agencyName: profileAgencyName(admin.agencyName),
      agencyLogo: profileAgencyLogo(admin.agencyLogo)
    };
  }

  function findLocalAgency(users, agencyId) {
    const id = String(agencyId || '').trim();
    if (!id) return null;
    return localAgencyDirectory(users).find((agency) => agency.id === id) || null;
  }

  function localAgencyDirectory(users) {
    const byId = new Map();
    users.forEach((item) => {
      if (!item || item.role !== 'admin' || !item.agencyName) return;
      const id = adminAgencyId(item);
      if (!id) return;
      const existing = byId.get(id);
      if (!existing || item.id === id) byId.set(id, localAgencyRecord(item));
    });
    return Array.from(byId.values()).sort((a, b) => a.agencyName.localeCompare(b.agencyName));
  }

  function localDriverApplication(driver) {
    return {
      id: driver.id,
      name: driver.name,
      email: driver.email,
      busPlateNumber: driver.busPlateNumber || null,
      travelActive: Boolean(driver.travelActive),
      agencyId: driver.agencyId || null,
      agencyName: profileAgencyName(driver.agencyName),
      agencyApprovalStatus: normalizeAgencyApprovalStatus(driver.agencyApprovalStatus),
      agencyRequestedAt: profileTimestamp(driver.agencyRequestedAt),
      agencyReviewedAt: profileTimestamp(driver.agencyReviewedAt),
      updatedAt: Number(driver.updatedAt) || Number(driver.createdAt) || 0
    };
  }

  function localAdminMember(user, agencyId) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      isOwner: user.id === agencyId,
      agencyId: user.agencyId || null,
      agencyApprovalStatus: normalizeAgencyApprovalStatus(user.agencyApprovalStatus),
      agencyRequestedAt: profileTimestamp(user.agencyRequestedAt),
      agencyReviewedAt: profileTimestamp(user.agencyReviewedAt),
      updatedAt: Number(user.updatedAt) || Number(user.createdAt) || 0
    };
  }

  function localLinkedAgency(users, driver) {
    if (!driver || !driver.agencyId) return null;
    return findLocalAgency(users, driver.agencyId);
  }

  function assertLocalDriverApprovedForTravel(users, driver) {
    if (!driver || !driver.agencyId || normalizeAgencyApprovalStatus(driver.agencyApprovalStatus) === 'none') {
      throw makeError('Select a transportation agency and wait for approval before switching ON TRAVEL.', 409, 'AGENCY_REQUIRED');
    }
    const agency = localLinkedAgency(users, driver);
    if (!agency) {
      throw makeError('Your selected transportation agency is no longer available. Choose another agency and wait for approval.', 409, 'AGENCY_UNAVAILABLE');
    }
    const status = normalizeAgencyApprovalStatus(driver.agencyApprovalStatus);
    if (status === 'pending') {
      throw makeError(`${agency.agencyName} has not approved your driver request yet. ON TRAVEL stays locked until your agency approves you.`, 409, 'AGENCY_PENDING');
    }
    if (status === 'rejected') {
      throw makeError(`${agency.agencyName} rejected your driver request. Choose another agency or request approval again.`, 409, 'AGENCY_REJECTED');
    }
    return agency;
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
      let chosenAgency = null;
      if (role === 'admin') {
        const requestedAgencyId = normalizeAdminAgencyChoice(payload && payload.agencyId);
        if (requestedAgencyId) {
          chosenAgency = findLocalAgency(users, requestedAgencyId);
          if (!chosenAgency) {
            throw makeError('That transportation agency is no longer available. Choose NEW AGENCY to create one.', 404, 'AGENCY_NOT_FOUND');
          }
        }
      }
      const salt = randomSalt();
      const now = Date.now();
      const user = {
        id: randomId('u'),
        name,
        email,
        role,
        passwordHash: await hashPassword(password, salt),
        salt,
        busPlateNumber: null,
        travelActive: false,
        agencyId: chosenAgency ? chosenAgency.id : null,
        agencyName: chosenAgency ? chosenAgency.agencyName : null,
        agencyLogo: chosenAgency ? chosenAgency.agencyLogo : null,
        agencyApprovalStatus: chosenAgency ? 'pending' : 'none',
        agencyRequestedAt: chosenAgency ? now : null,
        agencyReviewedAt: null,
        createdAt: now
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
    async changePassword(payload) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      const currentPassword = String((payload && payload.currentPassword) || '');
      const newPassword = String((payload && payload.newPassword) || '');
      if (!currentPassword) throw makeError('Enter your current password.', 400, 'INVALID_PASSWORD');
      const currentHash = await hashPassword(currentPassword, user.salt || '');
      if (currentHash !== user.passwordHash) {
        throw makeError('Your current password is incorrect.', 401, 'INVALID_CREDENTIALS');
      }
      validatePassword(newPassword, { strict: true });
      const users = readUsers();
      const stored = users.find((item) => item.id === user.id);
      if (!stored) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      const salt = randomSalt();
      stored.salt = salt;
      stored.passwordHash = await hashPassword(newPassword, salt);
      stored.updatedAt = Date.now();
      writeUsers(users);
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
      const agencyId = adminAgencyId(stored);
      const now = Date.now();
      users.forEach((item) => {
        if (item.role === 'admin' && (item.id === agencyId || adminAgencyId(item) === agencyId)) {
          item.agencyId = agencyId;
          item.agencyName = agencyName;
          item.agencyLogo = agencyLogo;
          item.updatedAt = now;
        } else if (item.role === 'driver' && item.agencyId === agencyId) {
          item.agencyName = agencyName;
          item.agencyLogo = agencyLogo;
        }
      });
      writeUsers(users);
      notifyLocal();
      return publicUser(stored);
    },
    async getAgencies() {
      return localAgencyDirectory(readUsers());
    },
    async setDriverAgency(agencyId) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'driver') throw makeError('Only bus driver accounts can choose a transportation agency.', 403, 'FORBIDDEN');
      if (user.travelActive) {
        throw makeError('Switch OFF TRAVEL before changing your transportation agency.', 409, 'TRAVEL_ACTIVE');
      }
      const id = String(agencyId || '').trim();
      if (!id) throw makeError('Select a transportation agency.', 400, 'INVALID_AGENCY');
      const users = readUsers();
      const stored = users.find((item) => item.id === user.id);
      if (!stored) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      const agency = findLocalAgency(users, id);
      if (!agency) {
        throw makeError('That transportation agency is not available. Choose another agency.', 404, 'AGENCY_NOT_FOUND');
      }
      const sameAgency = stored.agencyId === agency.id;
      const status = normalizeAgencyApprovalStatus(stored.agencyApprovalStatus);
      if (!(sameAgency && (status === 'approved' || status === 'pending'))) {
        stored.agencyApprovalStatus = 'pending';
        stored.agencyRequestedAt = Date.now();
        stored.agencyReviewedAt = null;
      }
      stored.agencyId = agency.id;
      stored.agencyName = agency.agencyName;
      stored.agencyLogo = agency.agencyLogo || null;
      stored.updatedAt = Date.now();
      writeUsers(users);
      notifyLocal();
      return publicUser(stored);
    },
    async getAgencyDrivers() {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can review drivers.', 403, 'FORBIDDEN');
      const agencyId = adminAgencyId(user);
      return readUsers()
        .filter((item) => item.role === 'driver' && item.agencyId === agencyId)
        .map(localDriverApplication)
        .sort((a, b) => {
          const aPending = a.agencyApprovalStatus === 'pending' ? 0 : 1;
          const bPending = b.agencyApprovalStatus === 'pending' ? 0 : 1;
          if (aPending !== bPending) return aPending - bPending;
          return (b.agencyRequestedAt || 0) - (a.agencyRequestedAt || 0);
        });
    },
    async reviewDriverAgency(driverId, decision) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can review drivers.', 403, 'FORBIDDEN');
      const id = String(driverId || '').trim();
      if (!id) throw makeError('Choose a driver request to review.', 400, 'INVALID_DRIVER');
      if (decision !== 'approved' && decision !== 'rejected') {
        throw makeError('Choose whether to approve or reject this driver.', 400, 'INVALID_DECISION');
      }
      const users = readUsers();
      const admin = users.find((item) => item.id === user.id);
      if (!admin || admin.role !== 'admin') throw makeError('Only administrator accounts can review drivers.', 403, 'FORBIDDEN');
      if (!admin.agencyName) {
        throw makeError('Save your transportation agency name before reviewing driver requests.', 409, 'AGENCY_PROFILE_REQUIRED');
      }
      const agencyId = adminAgencyId(admin);
      const driver = users.find((item) => item.id === id && item.role === 'driver' && item.agencyId === agencyId);
      if (!driver) throw makeError('Driver request not found for your agency.', 404, 'DRIVER_NOT_FOUND');
      const now = Date.now();
      driver.agencyApprovalStatus = decision;
      driver.agencyReviewedAt = now;
      driver.updatedAt = now;
      let endedTravel = false;
      if (decision !== 'approved' && driver.travelActive) {
        driver.travelActive = false;
        const buses = localBusesFresh();
        if (buses[driver.id]) {
          buses[driver.id].active = false;
          buses[driver.id].updatedAt = now;
        }
        writeUsers(users);
        saveLocalBuses(buses);
        endedTravel = true;
      } else {
        writeUsers(users);
      }
      notifyLocal();
      return localDriverApplication(driver);
    },
    async updateAgencyDriver(driverId, payload) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can update drivers.', 403, 'FORBIDDEN');
      const id = String(driverId || '').trim();
      if (!id) throw makeError('Choose a driver to edit.', 400, 'INVALID_DRIVER');
      const buses = localBusesFresh();
      const users = readUsers();
      const admin = users.find((item) => item.id === user.id && item.role === 'admin');
      if (!admin) throw makeError('Only administrator accounts can update drivers.', 403, 'FORBIDDEN');
      if (!admin.agencyName) {
        throw makeError('Save your transportation agency name before updating driver details.', 409, 'AGENCY_PROFILE_REQUIRED');
      }
      const agencyId = adminAgencyId(admin);
      const driver = users.find((item) => item.id === id && item.role === 'driver' && item.agencyId === agencyId);
      if (!driver) throw makeError('Driver request not found for your agency.', 404, 'DRIVER_NOT_FOUND');
      const name = validateName(payload && payload.name);
      const hasPlate = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'busPlateNumber'));
      const previousPlate = driver.busPlateNumber || null;
      let nextPlate = previousPlate;
      if (hasPlate) {
        const rawPlate = payload.busPlateNumber;
        nextPlate = rawPlate === null || rawPlate === undefined || String(rawPlate).trim() === ''
          ? null
          : validatePlateNumber(rawPlate);
      }
      const plateChanged = nextPlate !== previousPlate;
      if (plateChanged && driver.travelActive) {
        throw makeError("Switch OFF TRAVEL before changing this driver's bus plate number.", 409, 'TRAVEL_ACTIVE');
      }
      if (plateChanged && nextPlate && users.some((item) => item.role === 'driver' && item.id !== driver.id && item.busPlateNumber === nextPlate)) {
        throw makeError('That bus plate number is already registered to another driver.', 409, 'PLATE_TAKEN');
      }
      driver.name = name;
      driver.busPlateNumber = nextPlate;
      driver.updatedAt = Date.now();
      writeUsers(users);
      const bus = buses[driver.id];
      if (bus) {
        let busChanged = false;
        if (bus.driverName !== name) {
          bus.driverName = name;
          busChanged = true;
        }
        if (bus.plateNumber !== nextPlate) {
          bus.plateNumber = nextPlate;
          busChanged = true;
        }
        if (busChanged) saveLocalBuses(buses);
      }
      notifyLocal();
      return localDriverApplication(driver);
    },
    async deleteAgencyDriver(driverId) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can remove drivers.', 403, 'FORBIDDEN');
      const id = String(driverId || '').trim();
      if (!id) throw makeError('Choose a driver to remove.', 400, 'INVALID_DRIVER');
      const buses = localBusesFresh();
      const users = readUsers();
      const admin = users.find((item) => item.id === user.id && item.role === 'admin');
      if (!admin) throw makeError('Only administrator accounts can remove drivers.', 403, 'FORBIDDEN');
      const agencyId = adminAgencyId(admin);
      const driver = users.find((item) => item.id === id && item.role === 'driver' && item.agencyId === agencyId);
      if (!driver) throw makeError('Driver request not found for your agency.', 404, 'DRIVER_NOT_FOUND');
      const now = Date.now();
      let endedTravel = false;
      if (driver.travelActive) {
        driver.travelActive = false;
        if (buses[driver.id]) {
          buses[driver.id].active = false;
          buses[driver.id].updatedAt = now;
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
      writeUsers(users);
      if (endedTravel) saveLocalBuses(buses);
      notifyLocal();
      return { ...localDriverApplication(driver), removed: true };
    },
    async getAgencyAdmins() {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can view agency members.', 403, 'FORBIDDEN');
      const agencyId = adminAgencyId(user);
      return readUsers()
        .filter((item) => item.role === 'admin' && item.agencyId === agencyId)
        .map((item) => localAdminMember(item, agencyId));
    },
    async reviewAgencyAdmin(memberId, decision) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can review members.', 403, 'FORBIDDEN');
      const id = String(memberId || '').trim();
      if (!id) throw makeError('Choose an administrator to review.', 400, 'INVALID_MEMBER');
      if (id === user.id) throw makeError('You cannot review your own account.', 400, 'INVALID_MEMBER');
      if (decision !== 'approved' && decision !== 'rejected') {
        throw makeError('Choose whether to approve or decline this administrator.', 400, 'INVALID_DECISION');
      }
      const users = readUsers();
      const admin = users.find((item) => item.id === user.id && item.role === 'admin');
      if (!admin) throw makeError('Only administrator accounts can review members.', 403, 'FORBIDDEN');
      const agencyId = adminAgencyId(admin);
      const member = users.find((item) => item.id === id && item.role === 'admin' && item.agencyId === agencyId);
      if (!member) throw makeError('Administrator not found for your agency.', 404, 'MEMBER_NOT_FOUND');
      if (member.id === agencyId) {
        throw makeError('The agency owner account cannot be changed here.', 403, 'OWNER_PROTECTED');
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
      writeUsers(users);
      notifyLocal();
      return localAdminMember(member, agencyId);
    },
    async updateAgencyAdmin(memberId, payload) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can update members.', 403, 'FORBIDDEN');
      const id = String(memberId || '').trim();
      if (!id) throw makeError('Choose an administrator to edit.', 400, 'INVALID_MEMBER');
      if (id === user.id) throw makeError('Use the profile popup to edit your own account.', 400, 'INVALID_MEMBER');
      const users = readUsers();
      const admin = users.find((item) => item.id === user.id && item.role === 'admin');
      if (!admin) throw makeError('Only administrator accounts can update members.', 403, 'FORBIDDEN');
      const agencyId = adminAgencyId(admin);
      const member = users.find((item) => item.id === id && item.role === 'admin' && item.agencyId === agencyId);
      if (!member) throw makeError('Administrator not found for your agency.', 404, 'MEMBER_NOT_FOUND');
      if (member.id === agencyId) {
        throw makeError('The agency owner account cannot be changed here.', 403, 'OWNER_PROTECTED');
      }
      member.name = validateName(payload && payload.name);
      member.updatedAt = Date.now();
      writeUsers(users);
      notifyLocal();
      return localAdminMember(member, agencyId);
    },
    async deleteAgencyAdmin(memberId) {
      const user = currentLocalUser();
      if (!user) throw makeError('Please sign in to continue.', 401, 'UNAUTHENTICATED');
      if (user.role !== 'admin') throw makeError('Only administrator accounts can remove members.', 403, 'FORBIDDEN');
      const id = String(memberId || '').trim();
      if (!id) throw makeError('Choose an administrator to remove.', 400, 'INVALID_MEMBER');
      if (id === user.id) throw makeError('You cannot remove your own account.', 400, 'INVALID_MEMBER');
      const users = readUsers();
      const admin = users.find((item) => item.id === user.id && item.role === 'admin');
      if (!admin) throw makeError('Only administrator accounts can remove members.', 403, 'FORBIDDEN');
      const agencyId = adminAgencyId(admin);
      const member = users.find((item) => item.id === id && item.role === 'admin' && item.agencyId === agencyId);
      if (!member) throw makeError('Administrator not found for your agency.', 404, 'MEMBER_NOT_FOUND');
      if (member.id === agencyId) {
        throw makeError('The agency owner account cannot be changed here.', 403, 'OWNER_PROTECTED');
      }
      const now = Date.now();
      member.agencyId = null;
      member.agencyName = null;
      member.agencyLogo = null;
      member.agencyApprovalStatus = 'none';
      member.agencyRequestedAt = null;
      member.agencyReviewedAt = null;
      member.updatedAt = now;
      writeUsers(users);
      notifyLocal();
      return { ...localAdminMember(member, agencyId), removed: true };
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
        assertLocalDriverApprovedForTravel(users, stored);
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
      const users = readUsers();
      const stored = users.find((item) => item.id === user.id);
      const buses = localBusesFresh();
      const bus = buses[user.id];
      if (!stored || !bus || !bus.active) throw makeError('Start travel before sharing your location.', 409, 'NOT_TRAVELING');
      try {
        assertLocalDriverApprovedForTravel(users, stored);
      } catch (error) {
        stored.travelActive = false;
        bus.active = false;
        bus.updatedAt = Date.now();
        writeUsers(users);
        saveLocalBuses(buses);
        throw error;
      }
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
    changePassword: (...args) => active().changePassword(...args),
    setAgencyProfile: (...args) => active().setAgencyProfile(...args),
    getAgencies: (...args) => active().getAgencies(...args),
    setDriverAgency: (...args) => active().setDriverAgency(...args),
    getAgencyDrivers: (...args) => active().getAgencyDrivers(...args),
    reviewDriverAgency: (...args) => active().reviewDriverAgency(...args),
    updateAgencyDriver: (...args) => active().updateAgencyDriver(...args),
    deleteAgencyDriver: (...args) => active().deleteAgencyDriver(...args),
    getAgencyAdmins: (...args) => active().getAgencyAdmins(...args),
    reviewAgencyAdmin: (...args) => active().reviewAgencyAdmin(...args),
    updateAgencyAdmin: (...args) => active().updateAgencyAdmin(...args),
    deleteAgencyAdmin: (...args) => active().deleteAgencyAdmin(...args),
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

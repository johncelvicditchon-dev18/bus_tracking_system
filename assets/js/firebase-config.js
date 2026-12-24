/* ==========================================================================
   Waypoint Maps — Firebase configuration
   Loaded before assets/js/backend.js. When this config is present and the Firebase
   SDK can be loaded, accounts (Firebase Authentication), profile/plate/driver
   documents (Cloud Firestore), and live bus coordinates (Firebase Realtime
   Database) are handled by Firebase.

   Set window.WAYPOINT_FIREBASE_CONFIG = null to disable Firebase and fall
   back to server.js or the browser-local demo store.
   ========================================================================== */

window.WAYPOINT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyAx2UT1e3JTx3u9kqJIbOjDsqTaQuxqwA4",
  authDomain: "bus-tracking-system-c6fc4.firebaseapp.com",
  databaseURL: "https://bus-tracking-system-c6fc4-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "bus-tracking-system-c6fc4",
  storageBucket: "bus-tracking-system-c6fc4.firebasestorage.app",
  messagingSenderId: "298208161567",
  appId: "1:298208161567:web:5e633c4bfb86f902bd4a2a",
  measurementId: "G-B62S08FRGE"
};

// Pinned Firebase JS SDK version (modular build loaded from gstatic.com).
window.WAYPOINT_FIREBASE_SDK_VERSION = "13.5.1";

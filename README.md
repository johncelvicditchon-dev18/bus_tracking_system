# Waypoint Maps

A standalone, responsive interactive map page built with **HTML, CSS, vanilla JavaScript, Leaflet 1.9.4, and MapLibre GL JS 5**. The guest landing uses a full-bleed Tangub City street-map image (`assets/images/landing_page_bg.png`) behind a modern hero card; once signed in, the map opens on a Google Maps–style **satellite hybrid** view of the whole Philippines — centered and fitted to the archipelago — and can switch to a street map with building footprints, land use, and an OpenStreetMap tree overlay.

It lives in its own folder and has no build step: Leaflet and MapLibre GL JS (with the Leaflet plugin) are self-hosted under `assets/vendor/`, the map code is in `assets/js/app.js`, and accounts + live bus tracking are handled by **Firebase Authentication, Cloud Firestore, and Firebase Realtime Database** through `assets/js/firebase-config.js`, `assets/js/backend.js`, `assets/js/auth.js`, and `assets/js/tracking.js`. An optional zero-dependency Node server (`server.js`) and a browser-local demo store remain as fallbacks.

## Features

- **Satellite hybrid basemap (default)** — Esri World Imagery with live OpenStreetMap vector overlays: road fills and casings, street names, neighborhood and city labels, shields, and colored custom POI markers (shopping, food, health, education, parks, lodging, transit, fuel, places of worship, civic). POIs are grouped into zoom tiers so the city view stays as clean as a native maps app.
- **Street map mode** — a Satellite / Map pill switches to the OpenFreeMap Liberty vector style (buildings, land use, water, POIs) and adds a tree icon overlay from OpenStreetMap data when zoomed in close. The switch swaps styles in place and updates attribution to match the active basemap.
- **Full-screen map** with drag, scroll/pinch zoom (half-step zoom controls), keyboard controls, scale bar, and correct attribution. Behind the guest landing card the map keeps the old blurred Tangub City backdrop (`CONFIG.landingCenter` / `CONFIG.landingZoom`) as a fallback under the landing image; for signed-in passengers and drivers the camera fits the entire Philippines (Batanes to Tawi-Tawi) below the top bar and keeps that framing across role and layout changes until the user moves the map; it is never presented as the visitor's location. Panning, inertia, keyboard panning, fly/fit animations, search results, and locate actions are all constrained to Philippine bounds, so the camera cannot leave the country (a fix outside the country is clamped to the nearest edge).
- **Rotate & tilt the map** — twist two fingers (or right-drag / Ctrl+drag on desktop) to spin the basemap a full 360°, pinch to zoom, and drag two fingers up/down (or drag vertically while rotating) to tilt into a 3D view up to 60°. The compass button resets to north-up & flat and the tilt button toggles the 3D view; markers, pins, popups, and tooltips stay upright and glued to their locations in every orientation (only their anchor points follow the rotated map), while route lines and circles follow the rotated basemap; searches, locate, and route flights keep the current bearing instead of snapping north-up.
- **Place search** for cities, streets, establishments, addresses, and landmarks via Nominatim. Searches run only on submit (no autocomplete), are throttled to respect the public usage policy, and show loading, empty, and retryable error states. Direct `latitude, longitude` input is also supported.
- **Custom pins** — click the pin button, then click the map to drop a marker with a popup showing its name, coordinates, copy button, and directions shortcuts. Pins can be removed from their popup.
- **My Location** — uses the real Geolocation API coordinates (never simulated), draws an accuracy circle and custom marker, and explains denial, unavailable, timeout, unsupported, and insecure-context errors. The automatic locate after sign-in/deep-link and the **My Location** button both fly to the fresh fix at street-level zoom (`CONFIG.userLocationZoom`), with follow mode on for passengers; if GPS is denied or unavailable the map stays on the Philippines overview.
- **Driving directions** — search or pick an origin and destination on the map, view the route line with A/B markers, estimated driving time, and distance from OSRM, swap the points, retry failed requests, and clear the route.
- **Responsive layout** — floating side panel on desktop/tablet; scrollable bottom sheet on phones, including 320px-wide screens and short landscape viewports.
- **Accessible interactions** — visible labels, `aria-pressed`/`aria-live` states, keyboard-navigable result lists (arrow keys, Enter, Escape), focus styles, and reduced-motion support.
- **Accounts (Gmail + password or Google)** - separate `pages/login.html` and `pages/signup.html` pages. Only Gmail addresses (`@gmail.com`) are accepted; passwords need at least 8 characters, including uppercase, lowercase, a number, and a special character. On `pages/signup.html`, the person must first choose **Passenger**, **Bus driver**, or **Administrator** before **Continue with Google** is enabled (Firebase mode opens Google's account chooser so a Google account can be picked). All three roles can also sign up with Gmail + password (**Full Name**, **Gmail address**, **Password**, and role). Choosing **Administrator** reveals a custom **Agency** dropdown listing existing agencies — each with its uploaded logo or initial badge and a join hint — plus the default **NEW AGENCY** option, so a new administrator can either join an existing agency's shared dashboard or create a new agency; the same choice is sent with password or Google sign-up. The picker supports mouse and keyboard selection (arrow keys, Home/End, Enter, Escape) and refreshes the selected agency's logo in the trigger. Sign-up does not ask drivers for a **Bus Plate Number**; drivers add it in the driver dashboard and cannot switch **ON TRAVEL** until it is saved. Administrators are sent to `pages/admin.html` instead of the map. On `pages/login.html`, Google is for existing accounts; new Google users are directed to create an account with a role. The map itself stays public and fully usable without signing in.
- **Administrator dashboard (no map)** - signed-in administrators never load or use the map. They land on a dedicated, minimalist `pages/admin.html` dashboard with sidebar tabs (**Overview**, **Agency setup**, **Drivers**, **My account**); only the selected tab's content is shown, with the active tab reflected in the URL hash and in-page links switching tabs. **Agency setup** holds the **Transportation Agency Name** (2-100 characters) and agency logo upload (PNG, JPG, or WebP up to 600 KB) with a preview. The agency setup is saved to the shared agency profile across Firebase, the bundled Node server, and browser-local demo mode, and can be updated or removed at any time. The **Drivers** tab shows drivers linked to the agency in a compact table with **PLATE NUMBER**, **DRIVER NAME**, **GMAIL ACCOUNT**, and **ACTION** columns; each row offers **APPROVED** (approves the driver; disabled once approved), **EDIT** (updates the driver's name and bus plate number; the sign-in email stays read-only), and **DELETE** (removes the driver from the agency after confirmation), with a pending-count badge and live refresh. Administrators who joined the same agency share its name, logo, driver list, and approvals. Visiting `index.html` while signed in as an administrator redirects back to `pages/admin.html`.
- **Live buses and driver status for passengers** — signed-in passengers get a **Live buses** button (with a running-bus count badge) and panel listing every ON TRAVEL bus with its plate, driver, speed, and last update time, followed by a **Driver travel status** directory showing each registered driver as **ON TRAVEL** or **OFF TRAVEL** in real time. Buses appear as pulsing markers with plate labels on the map; each popup/list item offers **Directions to bus** and center-on-map. Passengers also get their own **Your live location** card (live/off chip, coordinates, GPS accuracy, and last-update time) above the list and a blue **YOU ARE HERE** pin on the map with an accuracy ring. The device's position streams continuously through `watchPosition` (the same live GPS approach drivers use), so the pin, popup coordinates, and card update as the passenger moves; the map follows the pin until the passenger pans or picks another place, and the card's target button (or the map locate button) recenters and resumes following. Passenger positions stay on the device only and are never sent to the server or shown to other users.
- **Driver dashboard** — signed-in drivers add a unique Bus Plate ID Number (4–15 characters) in **Driver profile**, choose a **Transportation agency** in the **Transportation agency** card, and wait for that agency to approve them before using the **ON TRAVEL / OFF TRAVEL** switch to share the device's real GPS position with passengers in real time (about every 2–3 seconds, with a heartbeat). The **ON TRAVEL** switch stays locked until a plate number is saved and the selected agency has approved the driver (pending, rejected, or unselected drivers see the reason and cannot start travel). Switching to another agency while unapproved resets the request to pending; changing agencies requires OFF TRAVEL. If approval is revoked while travelling, the backend ends travel, rolls back location updates, and passengers stop seeing the bus. The driver dashboard shows the driver's account, agency approval badge, live trip status, and profile in compact cards, where the driver can update their full name and bus plate (plate changes require OFF TRAVEL) and re-request approval after a rejection. The switch writes the driver's travel status to the database immediately, so passengers see ON TRAVEL / OFF TRAVEL change live. Switching OFF TRAVEL, signing out, closing the tab, or losing GPS stops sharing and takes the bus offline after two minutes without updates. While OFF TRAVEL, the driver's own map still centers on their device location and shows a slate **OFF TRAVEL** pin with an indicator popup (visible only to that driver).
- **Guest access stays intact** — guests never see bus markers or the live list; account features only appear after sign-in.
- **Graceful fallbacks** — if WebGL is unavailable, the style cannot be fetched, or the vector map fails to start, the page falls back to raster OpenStreetMap tiles and hides the basemap switch. If satellite imagery fails to load, it switches to the street map and explains why with a toast. If Firebase is disabled or its SDK cannot be loaded, the app uses the Node account server when reachable, and otherwise falls back to a browser-local demo store.

## Run locally

### With Firebase (default, recommended)

`assets/js/firebase-config.js` already contains the `bus-tracking-system-c6fc4` project configuration. When it is present, login, sign-up, sign-out, passenger/driver profiles, and live bus coordinates (latitude/longitude) are handled by **Firebase Authentication** and **Firebase Realtime Database**. No Node server, no `npm install`, and no build step are needed.

One-time setup in the [Firebase console](https://console.firebase.google.com/project/bus-tracking-system-c6fc4):

1. **Enable Email/Password sign-in** — Authentication → Sign-in method → Email/Password → Enable. Until this is done, login and sign-up show *"Email/password sign-in is not enabled for this Firebase project…"*.
2. **Enable Google sign-in (passenger, driver, and administrator Google sign-up)** — Authentication → Sign-in method → Google → Enable, choose a project support email, and save. Until this is done, **Continue with Google** shows *"Google sign-in is not enabled for this Firebase project…"*.
3. **Publish the security rules** — Firebase configuration and rules live in the [`firebase/`](firebase) folder. In the console, paste [`firebase/firestore.rules`](firebase/firestore.rules) into Cloud Firestore → Rules → Publish, and [`firebase/database.rules.json`](firebase/database.rules.json) into Realtime Database → Rules → Publish. With the Firebase CLI: `cd firebase` then `firebase deploy --only firestore:rules,database` (uses `firebase/firebase.json`). The rules keep the `agencies` directory publicly readable (so the sign-up page can list agencies before sign-in), let signed-in users read the `drivers` records (travel status + live coordinates), let drivers write only their own driver record, keep each profile's role fixed after creation and restrict an administrator's agency membership, and let drivers create/update only their own `pending` agency request while any administrator of the matching agency reviews it through the shared `agencyId`; each Bus Plate ID is reserved for one driver.
4. **Authorized domains** — `localhost` and `127.0.0.1` work out of the box for email/password and Google pop-up sign-in. When deployed, add your site's domain under Authentication → Settings → Authorized domains (Google sign-in rejects unlisted domains).

Then serve the folder with any static server (or Firebase Hosting), for example:

```bash
npx serve .
# or: python -m http.server 8080
```

and open <http://localhost:8080/pages/signup.html>. Use `localhost` or HTTPS so the browser allows the driver's GPS sharing. Accounts created earlier in `data/db.json` or browser `localStorage` are not migrated - create them again on the sign-up page.

#### Firebase data model

Firebase uses **Cloud Firestore** for durable, organized documents and **Realtime Database** for the fast-changing live GPS JSON.

**Cloud Firestore documents**

| Document | Written by | Contents |
| --- | --- | --- |
| `users/{uid}` | the signed-in user | `uid`, `name`, `email`, `role` (`passenger` / `driver` / `admin`), `busPlateNumber`, `travelActive`, `agencyId` (shared agency id for administrators), `agencyName`, `agencyLogo` (base64 data URL for administrators), `provider` (`google.com` for Google accounts), `createdAt`, `updatedAt` |
| `agencies/{agencyId}` | any administrator of the agency | `id` (creating administrator's uid), `agencyName`, `agencyLogo`, `adminName`, `updatedAt` — public directory shown on sign-up and browsed by drivers; shared by every administrator whose `agencyId` matches |
| `agencyDrivers/{driverUid}` | the driver requesting approval; reviewed, edited, or deleted by the matching agency admin | `driverId`, `agencyId`, `agencyName`, `agencyLogo`, `driverName`, `email`, `plateNumber`, `travelActive`, `status` (`pending` / `approved` / `rejected`), `requestedAt`, `reviewedAt`, `updatedAt` |
| `plates/{plate}` | the driver who owns it | `plate`, `uid`, `updatedAt` — claimed inside a Firestore transaction so two drivers cannot register the same Bus Plate ID |
| `drivers/{uid}` | the signed-in driver | `id`, `driverName`, `plateNumber`, `travelActive` (ON TRAVEL / OFF TRAVEL), `startedAt`, `createdAt`, `updatedAt` |

**Realtime Database JSON**

| Path | Written by | Contents |
| --- | --- | --- |
| `liveDrivers/{uid}` | the signed-in driver | `id`, `driverName`, `plateNumber`, `travelActive`, `lat`, `lng`, `accuracy`, `speed`, `heading`, `startedAt`, `updatedAt` — the live bus position passengers listen to |
| `users/{uid}/travelActive` | onDisconnect mirror | Set to `false` automatically when the driver's connection drops |
| `users/{uid}`, `plates/{plate}`, `drivers/{uid}`, `buses/{uid}` (legacy) | previous schema | Kept readable in the rules so existing Realtime Database profiles migrate to Firestore on next sign-in. |

- **Sign up / login** use Firebase `createUserWithEmailAndPassword` / `signInWithEmailAndPassword`. On `pages/signup.html`, **Continue with Google** (`signInWithPopup` with `GoogleAuthProvider` and `prompt: 'select_account'`) requires a selected **Passenger**, **Bus driver**, or **Administrator** role before it opens the chooser, then creates the profile with that role. Selecting **Administrator** loads the public `agencies` directory into the **Agency** dropdown (default **NEW AGENCY**); choosing **NEW AGENCY** omits `agencyId` and creates a fresh agency, while selecting an existing agency stores that agency's id as the new administrator's `agencyId` and copies its current name/logo onto the profile. New Google driver accounts create the `drivers/{uid}` directory document without a plate; the plate is reserved when the driver saves it in the dashboard. New Google accounts are never created from `pages/login.html` without a role. Passwords are managed by Firebase Authentication and never written to the database. Sessions persist across reloads through Firebase Auth.
- **Administrator agency setup** — the `pages/admin.html` dashboard calls `setAgencyProfile`, which resolves the administrator's effective agency (`agencyId` or, for legacy owners, their own uid) and writes `agencyName`/`agencyLogo` (or `null` when removed) to every administrator profile in the shared agency and to `agencies/{agencyId}`, while resyncing linked `agencyDrivers` snapshots. Firestore rules allow any administrator of that agency to update it; passenger and driver accounts receive a `403 FORBIDDEN` response if they call the API. An administrator must save an agency name (2–100 characters) before approving drivers.
- **Driver agency approval, edit, and removal** — a signed-in driver browses `agencies/{agencyId}` and calls `setDriverAgency(agencyId)`, creating/updating `agencyDrivers/{uid}` as `pending` (blocked while ON TRAVEL). Only administrators of the agency matching the request's `agencyId` (`agencyId` or owner uid equals the agency id) can approve, edit, or delete it; drivers cannot mark themselves approved. The admin's **APPROVED** action approves the request, **EDIT** calls `updateAgencyDriver(driverId, { name, busPlateNumber? })` to rename the driver and/or change their bus plate (blocked with `TRAVEL_ACTIVE` while the driver is ON TRAVEL, with plate uniqueness enforced), and **DELETE** calls `deleteAgencyDriver(driverId)` to unlink the driver from the agency (clearing approval and agency fields, ending any active travel, and marking the bus inactive). Changing agencies while unapproved resets the request to `pending`, and deleting an approved driver removes their ON TRAVEL access (an active trip is ended by the backend). Both `setTravel(true)` and `sendLocation` verify the live approval state, so an unlinked driver is rolled back to OFF TRAVEL even if their tab is still open.
- **Driver registration** — a driver's account, `users/{uid}` Firestore document, and `drivers/{uid}` public document (initial status OFF TRAVEL, no plate yet) are created together. When the driver later saves a Bus Plate Number in the dashboard, the plate is reserved atomically; if it is already taken or a write fails, the plate reservation is rolled back so the driver can try another plate.
- **Travel status + coordinates** — the driver dashboard's ON TRAVEL / OFF TRAVEL switch calls `setTravel(true | false)`, which updates `users/{uid}` and `drivers/{uid}` in Firestore plus `liveDrivers/{uid}` in Realtime Database. While travelling, the driver's device writes `lat`, `lng`, `accuracy`, `speed`, `heading`, `travelActive: true`, and `updatedAt` to `liveDrivers/{uid}` about every 2 seconds. Passengers subscribe to the Firestore `drivers` directory and the Realtime Database `liveDrivers` JSON, merge both, and update the driver travel-status list and live bus markers in real time.
- **Going offline** — switching OFF TRAVEL or signing out sets `travelActive` to `false` in both Firestore and Realtime Database; Realtime Database `onDisconnect` handlers also set `liveDrivers/{uid}/travelActive` to `false` if the connection drops. A driver is shown as ON TRAVEL only while `travelActive` is `true` and the last update is less than two minutes old; otherwise passengers see OFF TRAVEL.
- `assets/js/firebase-config.js` holds the public web-app config (it is normal for this to be visible in client code; security comes from Authentication plus Firestore rules and Realtime Database rules). Set `window.WAYPOINT_FIREBASE_CONFIG = null` there to disable Firebase and use the fallbacks below.

### Progressive Web App (PWA)

Waypoint Maps is installable on Android, iOS, and desktop browsers:

- `manifest.webmanifest` defines the standalone app name, theme colors, icons, and shortcuts to **Sign in** and **Create account**.
- `sw.js` caches the app shell (`index.html`, `pages/login.html`, `pages/signup.html`, `pages/admin.html`, CSS, JS, vendor libraries, and icons) for fast launches and an offline fallback page (`pages/offline.html`). Live data - Firebase, map tiles, `/api` requests, and geolocation - always goes to the network.
- `assets/js/pwa.js` registers the service worker and shows an **Install app** button when the browser fires `beforeinstallprompt`.
- `assets/icons/` contains the app logo in SVG, 192px/512px, maskable, and Apple touch formats, plus the browser favicon PNGs. `favicon.ico` at the site root covers legacy browser requests. The same logo is used for the in-app brand marks on the map, sign-in, sign-up, and offline pages.

Service workers require **HTTPS** or `localhost`. When deploying, serve the site over HTTPS so installation and offline caching work.

### Fallback: bundled Node account + live tracking server

Used automatically when Firebase is disabled or its SDK cannot be loaded. Requires Node.js 18 or newer. No `npm install` is needed — `server.js` uses only Node's built-in modules.

```bash
node server.js
```

Then open <http://localhost:3000>. The server:

- serves the static files (`/` → `index.html`, `/login` → `pages/login.html`, `/signup` → `pages/signup.html`, `/admin` → `pages/admin.html`);
- stores accounts and live bus state in `data/db.json` (created automatically; scrypt password hashes, never plain text);
- issues an HttpOnly, SameSite=Lax `wp_session` cookie and exposes a JSON API under `/api` plus Server-Sent Events at `/api/events` for live bus updates;
- blocks direct downloads of `server.js` and the local-only `data/`, `firebase/`, and `docs/` folders.

Environment options: `PORT` (default `3000`), `COOKIE_SECURE=1` when serving over HTTPS (marks the session cookie `Secure`), `HOST` (default `0.0.0.0`).

> **Deploying live tracking:** browsers only allow geolocation on secure contexts. `http://localhost` and `http://127.0.0.1` are treated as secure; any other host must be served over **HTTPS**, otherwise drivers cannot start travel. Put `server.js` behind a TLS-terminating reverse proxy and set `COOKIE_SECURE=1`.

### Fallback: browser-local demo mode

The map, search, satellite imagery, vector overlays, pins, and directions still work from any static server — or even by double-clicking `index.html`. When neither Firebase nor `server.js` is available, the login and sign-up pages switch to **demo mode**: accounts and live buses are stored only in that browser (`localStorage` for users/buses, `sessionStorage` per tab for the signed-in session). Two tabs in the same browser can act as a driver and a passenger, which is handy for trying the feature. `file://` also uses demo mode, and browsers block geolocation there.

From this folder, use any static server, for example:

```bash
npx serve .
```

or, if Python is installed:

```bash
python -m http.server 8080
```

Then open the printed URL (for example `http://localhost:8080`).

> **Geolocation requirement:** browsers only allow location access on secure contexts. `http://localhost` and `http://127.0.0.1` count as secure; when deployed, the page must be served over **HTTPS**.

## Using the page

| Action | How |
| --- | --- |
| Change basemap | Use the **Satellite / Map** switch at the top right (below the search bar on small screens). |
| Search for a place | Type in the top search bar and press **Enter**. Select a result to center the map and open its popup. |
| Search coordinates | Enter `14.676, 121.0437` (latitude, longitude in decimal degrees) and press **Enter**. |
| Drop a pin | Click the **pin** button, then click the map. |
| Remove a pin | Open the pin popup and choose **Remove pin**. |
| Show your location | Click the **My Location** button and allow the browser prompt. The map flies to your position and resumes following (the camera stays within Philippine bounds). |
| Get directions | Click the **directions** button, then search for or map-pick the origin and destination. A route appears once both points are set. |
| Use a pin or place as a route point | Open its popup and choose **Directions**. A dropped pin or your current location also offers **Start here** / **Directions from here** to set the origin. |
| Cancel map-pick mode | Press **Esc** or click **Cancel** in the hint. |
| Create a passenger account | On `pages/signup.html`, choose **Passenger** first, then either click **Continue with Google** (pick a Google account in the chooser) or enter full name, Gmail address, and password. |
| Create a driver account | On `pages/signup.html`, choose **Bus driver** first, then click **Continue with Google**, or enter **Full Name**, **Gmail address**, and **Password** and create the account with the form. No plate number is needed at sign-up; add a unique **Bus Plate Number** in **Driver profile** after signing in. The **ON TRAVEL** switch stays locked until the plate number is saved. |
| Create an administrator account | On `pages/signup.html`, choose **Administrator** first and pick an **Agency** from the dropdown (**NEW AGENCY** to create one, or an existing agency to join its shared dashboard), then click **Continue with Google**, or enter **Full Name**, **Gmail address**, and **Password** and create the account with the form. You are taken straight to `pages/admin.html` (no map). |
| Set up your transportation agency | Open the **Agency setup** tab on `pages/admin.html`, enter the **Transportation Agency Name**, optionally choose a **PNG, JPG, or WebP** logo up to 600 KB, preview it, and click **Save agency setup**. Use **Remove logo** and save again to clear the logo. |
| Manage drivers | Open the **Drivers** tab on `pages/admin.html` to see drivers linked to your agency in a table (**PLATE NUMBER**, **DRIVER NAME**, **GMAIL ACCOUNT**, **ACTION**). Use **APPROVED** to approve a pending driver, **EDIT** to update the driver's name or bus plate (plate changes require OFF TRAVEL and the Gmail account is read-only), or **DELETE** to remove the driver from your agency after confirming; the nav badge and overview show pending requests. |
| Driver: choose agency and get approved | In the **Transportation agency** card on the driver dashboard, select an agency and click **Request approval**. The badge shows **Pending approval**, **Approved**, **Rejected**, or **Unavailable**; after a rejection, click **Request again**. |
| Sign in | Open `/login` (or click **Sign in** on the map) and enter your Gmail address and password, or click **Continue with Google** for an existing Google account. Administrators are sent to their dashboard instead of the map. |
| Driver: change name or bus plate | In **Driver profile**, edit **Full name** or **Bus plate number** and click **Save**. Bus plate changes are only available while OFF TRAVEL. |
| Driver: go ON TRAVEL | In the **Driver dashboard**, make sure your plate is saved and your agency approval badge is **Approved**, then switch the **ON TRAVEL / OFF TRAVEL** toggle on and allow location access. Your bus and ON TRAVEL status appear on passengers' screens right away. |
| Driver: go OFF TRAVEL | Switch the toggle off in the driver dashboard, or sign out. Closing the tab also takes the bus offline. The map centers on the driver's location with an **OFF TRAVEL** indicator pin (visible only to the driver). |
| Passenger: see live buses and driver status | Click the account chip or the **Live buses** button (count badge shows ON TRAVEL buses). The panel lists ON TRAVEL buses (select one to fly to it or get **Directions to bus**), your **Your live location** card, and a **Driver travel status** directory showing each driver as ON TRAVEL or OFF TRAVEL. |
| Passenger: see your live location | Allow location access when the map opens (or click the locate button). The map flies to your fresh fix at street-level zoom with your blue **YOU ARE HERE** pin, pulsing label, accuracy ring, and **Your live location** card updating in real time as you move; it follows you until you pan or choose another place. Use the locate button or the card's target button to recenter and resume following. If permission is blocked, the card shows **Off** with a retry hint and the map stays on the Philippines overview. |
| Sign out | Use **Sign out** at the bottom of the account panel, or on the login/sign-up page. |

### Live tracking API (fallback server mode)

In Firebase mode the browser talks to Firebase Authentication and the Realtime Database directly (see [Firebase data model](#firebase-data-model)); there is no `/api` involved. The endpoints below belong to the optional `server.js` fallback.

All endpoints are JSON under `/api`; driver endpoints require a signed-in driver session. For live bus updates, server mode also opens an SSE stream at `/api/events` (event `buses`), with a 12-second polling fallback in the browser.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | `{ ok: true, service: 'waypoint-api' }` — used to detect server vs. demo mode. |
| `POST /api/auth/signup` | `{ name, email, password, role: 'passenger' \| 'driver' \| 'admin', agencyId? }` → creates account + session. For `admin`, `agencyId` may be an existing agency id to join, or omitted/`new` to create a fresh agency; unknown ids return `404 AGENCY_NOT_FOUND`. |
| `POST /api/auth/login` | `{ email, password }` → session cookie. |
| `POST /api/auth/logout` | Ends the session (and stops any active travel). |
| `GET /api/auth/me` | Current user, or `401` (administrators include their effective `agencyId`). |
| `POST /api/profile` | `{ name }` → updates the signed-in user's full name (and live driver name while traveling). |
| `POST /api/admin/agency` | `{ agencyName, agencyLogo }` → administrator only; saves the shared agency's name (2-100 characters) and optional PNG/JPG/WebP logo data URL (≤ 600 KB), or `null` to clear the logo. Updates every administrator in the agency and resyncs linked drivers' agency snapshot. |
| `GET /api/agencies` | Public; `{ agencies: [{ id, agencyName, agencyLogo }] }` — registered agencies, deduplicated by agency id (the creating administrator's uid). Used by the sign-up dropdown and driver dashboard. |
| `POST /api/driver/agency` | `{ agencyId }` → driver selects an agency and requests approval (resets to `pending` when switching from an unapproved agency); blocked with `409 TRAVEL_ACTIVE` while ON TRAVEL. |
| `GET /api/admin/drivers` | Administrator only; `{ drivers: [...], pendingCount }` for drivers linked to the administrator's shared agency. |
| `POST /api/admin/drivers/approval` | Administrator only; `{ driverId, decision: 'approved' \| 'rejected' }` → approves, rejects, or revokes a linked driver. Rejecting/revoking ends active travel and marks the bus inactive. Requires a saved agency name (`409 AGENCY_PROFILE_REQUIRED`). |
| `POST /api/admin/drivers/update` | Administrator only; `{ driverId, name, busPlateNumber? }` → edits a linked driver's full name and optionally bus plate number (`409 TRAVEL_ACTIVE` if changing the plate while ON TRAVEL, `409 PLATE_TAKEN` if another driver owns it). Requires a saved agency name (`409 AGENCY_PROFILE_REQUIRED`). |
| `POST /api/admin/drivers/delete` | Administrator only; `{ driverId }` → unlinks a driver from the agency, clears their agency approval fields, ends any active travel, and marks the bus inactive. |
| `POST /api/driver/bus` | `{ plateNumber }` → sets/changes the driver's bus plate. Blocked while travel is active. |
| `POST /api/driver/travel` | `{ active: true, lat, lng, accuracy?, speed?, heading? }` starts travel; `{ active: false }` ends it. Starting is blocked unless the driver is approved by their selected agency (`AGENCY_REQUIRED`, `AGENCY_UNAVAILABLE`, `AGENCY_PENDING`, or `AGENCY_REJECTED`). |
| `POST /api/driver/location` | `{ lat, lng, accuracy?, speed?, heading? }` → updates the live position while traveling. Rolls travel back to OFF TRAVEL if agency approval is no longer active. |
| `GET /api/buses` | `{ buses: [...] }` — all currently running buses (stale after 2 minutes without updates). |

Running buses expose only public tracking data: driver id, driver name, plate number, coordinates, accuracy, speed (km/h), heading, timestamps, and `active`. Passwords and session tokens are never returned.

## Project structure

```
BUS TRACKING SYSTEM/
├── index.html              Map page shell, inline SVG icon sprite, panels and controls
├── pages/
│   ├── login.html          Sign-in page (Gmail + password, Continue with Google)
│   ├── signup.html         Sign-up page (role-first Google or Gmail + password; administrator agency dropdown)
│   ├── admin.html          Minimalist tabbed administrator dashboard (no map): overview, agency setup, drivers, account
│   └── offline.html        Offline fallback page served by the service worker
├── manifest.webmanifest    PWA manifest (standalone display, icons, shortcuts)
├── favicon.ico             Multi-size browser favicon (16/32/48)
├── sw.js                   Service worker: app-shell cache + offline fallback
├── server.js               Optional zero-dependency Node fallback server: static files, account API, live buses, SSE
├── .gitignore              Ignores local runtime data, logs, dependencies, and OS files
├── README.md
├── api/
│   └── health              Static probe answered by server.js at `/api/health`; on plain static hosts it returns `waypoint-static` so the app switches to demo mode without a console error
├── data/
│   └── db.json             Local accounts + live bus state (created by server.js; gitignored)
├── firebase/
│   ├── firebase.json       Firebase CLI config (`cd firebase && firebase deploy --only firestore:rules,database`)
│   ├── firestore.rules     Cloud Firestore security rules (publish before use)
│   └── database.rules.json Realtime Database security rules (publish before use)
├── assets/
│   ├── css/
│   │   ├── styles.css      Design tokens, layout, components, live-bus + driver dashboard styles
│   │   ├── auth.css        Login / sign-up page layout and form components
│   │   └── admin.css       Administrator dashboard layout, agency logo picker, and saved-agency preview
│   ├── js/
│   │   ├── app.js          Map setup, basemaps/satellite style, tree overlay, search, pins, geolocation, routing, UI wiring
│   │   ├── firebase-config.js  Firebase web app config + pinned SDK version (loaded before backend.js)
│   │   ├── backend.js      Account + live bus adapter (Firebase Auth + Firestore + Realtime Database, Node API client, or browser-local demo store)
│   │   ├── auth.js         Login and sign-up form validation, Google sign-in button, session banner
│   │   ├── admin.js        Administrator dashboard guard, agency name/logo form, upload validation, driver approvals, save + sign out
│   │   ├── tracking.js     Account chip, live bus list + driver travel status, driver ON/OFF TRAVEL switch, GPS sharing
│   │   └── pwa.js          Service worker registration + install prompt button
│   ├── icons/              App icon set (SVG, 192/512 PNG, maskable, Apple touch, favicon PNGs)
│   ├── images/             Optional raster artwork (bus/driver marker artwork)
│   └── vendor/
│       ├── leaflet/        Leaflet 1.9.4 JS, CSS, images, license
│       └── maplibre/       MapLibre GL JS 5, Leaflet-MapLibre plugin, CSS, licenses
└── docs/
    ├── branding/
    │   └── app-icon-source.png  Original app icon artwork used to generate the icon set
    └── screenshots/
        └── map-view.png         Map preview screenshot
```

The map page (`index.html`), `manifest.webmanifest`, `sw.js`, and `favicon.ico` intentionally stay at the web root so existing URLs, the service-worker scope, and PWA manifest paths keep working on static hosts. The sign-in, sign-up, administrator dashboard, and offline pages live in `pages/`; `server.js` keeps `/login`, `/signup`, and `/admin` aliases working.

`server.js` and `assets/js/backend.js` validate the same rules in every mode: Gmail-only addresses, password strength, name length, unique email, valid existing agency choices for administrators joining an agency, plate format when a driver saves one, unique plate, a saved plate before starting travel, a selected agency whose approval status is `approved` before starting travel or sharing location, a valid GPS fix to start travel, and for administrators a transportation agency name of 2-100 characters plus an optional PNG/JPG/WebP logo data URL up to 600 KB. In Firebase mode, Firebase Authentication enforces unique emails and stores password hashes, while a transaction on `plates/{plate}` enforces unique bus plates and Firestore rules restrict driver agency requests, shared-agency approval/detail edits, plate reservations, role/agency membership changes, and unlinking.

## Services and data sources

| Purpose | Service | Notes |
| --- | --- | --- |
| Accounts + live bus database | [Firebase](https://firebase.google.com/) (Authentication + Realtime Database, `asia-southeast1`) | Email/password and Google accounts, driver travel status, and live bus coordinates. Configured in `assets/js/firebase-config.js`; the Firebase JS SDK (v13.5.1) is loaded from `www.gstatic.com/firebasejs`. Requires the setup steps above. |
| Satellite imagery | [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) (`server.arcgisonline.com`) | Keyless raster tiles used as the base of the default satellite hybrid. Attribution is shown on the map (`Imagery © Esri, Vantor, Earthstar Geographics, and the GIS User Community`). Review Esri's terms before high-volume or commercial use. |
| Vector basemap and overlay | [OpenFreeMap](https://openfreemap.org/) (`tiles.openfreemap.org`, Liberty style) | Free, keyless vector tiles, sprites, glyphs, and style based on [OpenMapTiles](https://openmaptiles.org/) and OpenStreetMap data. The Liberty style is fetched at startup and transformed in memory for satellite hybrid mode; the same style renders the street map. |
| Tree overlay (street mode) | [Overpass API](https://overpass-api.de/) (`overpass-api.de/api/interpreter`) | Queries `natural=tree` nodes for the current view only while the street map is active and zoomed in (`treeMinZoom`). Cached in memory, with backoff and retry on rate limits or errors. Never queried in satellite mode. |
| Raster fallback tiles | [OpenStreetMap](https://www.openstreetmap.org/copyright) (`tile.openstreetmap.org`) | Used only when WebGL or the vector style fails. Served pages send a Referer header; local `file://` pages identify themselves with `X-Requested-With`. Respect the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/). |
| Geocoding | [Nominatim](https://nominatim.org/release-docs/latest/api/Search/) (`nominatim.openstreetmap.org`) | Public instance. Requests are explicit, serialized to roughly one per second, and cached in memory. For production or high volume, use your own Nominatim instance or a commercial geocoder. |
| Driving routes | [OSRM](https://project-osrm.org/) demo server (`router.project-osrm.org`) | Demo server with no uptime or accuracy guarantee. Estimates are based on OpenStreetMap road data and do not reflect live traffic. For production, self-host OSRM or use a commercial routing provider. |

The map/search/routing services need no API keys. Firebase uses the public web-app config in `assets/js/firebase-config.js`.

## Integrating into a website

The folder is self-contained, so you can copy it into your site and link to `index.html` (for example, a "Map" link in the navigation). Keeping it as a dedicated page is the simplest option and avoids style collisions with an existing site; if you prefer to inline it, include the contents of `assets/css/styles.css`, the markup from `index.html` (including the SVG sprite), and `assets/js/app.js` plus the `assets/vendor/` files it references.

The guest landing shows the Tangub City street-map image full-bleed behind the hero card; its path is declared once in the inline `background-image` style on `<section id="landing">` in `index.html` (`assets/images/landing_page_bg.png` by default), so changing that URL swaps the background without editing CSS. The old blurred city-scale live map (`CONFIG.landingCenter` `[8.0611, 123.7517]` / `CONFIG.landingZoom` `15.75`, stepped 0.5 wider below 1000px) still framed underneath as a fallback. For signed-in passengers and drivers the initial camera is not a fixed zoom: on load (and on role/layout changes until the user moves the map or auto-location resolves) the view is fitted to the Philippine land bounds, padded below the top bar and clear of the map controls, and snapped down to the nearest quarter zoom step so the whole country stays visible. The automatic locate after sign-in then flies to the user's fresh GPS fix at `CONFIG.userLocationZoom` (`17`, about 100 m across the scale readout) and follows live updates for passengers; if GPS is denied or times out the fitted overview remains. `CONFIG.defaultCenter` / `CONFIG.defaultZoom` (`[13.58, 121.8]` / `5`) are only the fallback camera before that fit is applied, and `CONFIG.userLocationZoom` (`17`) is the street-level zoom used by the automatic locate after sign-in and the explicit **My Location** action; none of these are presented as the visitor's location. The land bounds, hard pan limits, low-zoom slack, and framing padding live in `PH_VIEW` near the top of `assets/js/app.js`; change those (plus `CONFIG.defaultBasemap`) to target another country or area. Leaflet zoom is one full level higher than the MapLibre zoom used by the vector style.

## Limitations

- Driving is the only routing profile exposed in the UI.
- Route distance and duration are OSRM estimates; real travel time varies with traffic and conditions.
- Public Overpass, Nominatim, and OSRM demo endpoints are shared resources and may rate-limit or occasionally be unavailable; the UI surfaces retryable error messages (or silently retries the tree overlay with backoff) when they fail.
- The satellite hybrid overlays OpenStreetMap data on third-party imagery. Labels and POIs reflect what is mapped in OpenStreetMap, so they can be sparser than a commercial maps app, and they are not aligned to or endorsed by the imagery provider.
- Raster OpenStreetMap fallback is only used when the vector map cannot start. Hosted pages need a normal `Referrer-Policy` (the page sets `strict-origin-when-cross-origin`) for raster tiles; local `file://` viewing uses the identified-fetch fallback.
- Browser geolocation accuracy depends on the device, GPS/Wi-Fi, and permissions. The page shows the reported accuracy radius and shares the device's real position — passenger live tracking is only as fresh as the driver's device and connection.
- Accounts use Gmail addresses as usernames but do not verify ownership of the address (no email-confirmation or password-reset screen is implemented). Firebase Authentication is production-grade, but for a public deployment enable email verification and a password-reset flow, and add App Check / rate limiting as needed.
- Live driver records persist in the Realtime Database, but a driver is treated as ON TRAVEL only while `travelActive` is `true` and the last update is less than 2 minutes old. It becomes OFF TRAVEL immediately when the driver switches off travel, signs out, or closes the tab (via `onDisconnect` in Firebase mode; after the stale window at worst). Google sign-in and the older email/password flows fall back to the Node server or browser-local demo store when Firebase is disabled, where Google sign-in is unavailable and only live buses (shown as ON TRAVEL) are listed.
- Plain static hosting must use HTTPS (or `localhost`) for geolocation. If the Firebase CDN is blocked, the app falls back to `server.js` or browser-local demo mode.

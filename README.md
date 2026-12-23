# Waypoint Maps

A standalone, responsive interactive map page built with **HTML, CSS, vanilla JavaScript, Leaflet 1.9.4, and MapLibre GL JS 5**. It opens on a Google Maps–style **satellite hybrid** view of Tangub City, Misamis Occidental, and can switch to a street map with building footprints, land use, and an OpenStreetMap tree overlay.

It lives in its own folder and has no build step: Leaflet and MapLibre GL JS (with the Leaflet plugin) are self-hosted under `vendor/`, the map code is in `js/app.js`, and accounts + live bus tracking are handled by `js/backend.js`, `js/auth.js`, `js/tracking.js`, and an optional zero-dependency Node server (`server.js`).

## Features

- **Satellite hybrid basemap (default)** — Esri World Imagery with live OpenStreetMap vector overlays: road fills and casings, street names, neighborhood and city labels, shields, and colored custom POI markers (shopping, food, health, education, parks, lodging, transit, fuel, places of worship, civic). POIs are grouped into zoom tiers so the city view stays as clean as a native maps app.
- **Street map mode** — a Satellite / Map pill switches to the OpenFreeMap Liberty vector style (buildings, land use, water, POIs) and adds a tree icon overlay from OpenStreetMap data when zoomed in close. The switch swaps styles in place and updates attribution to match the active basemap.
- **Full-screen map** with drag, scroll/pinch zoom (half-step zoom controls), keyboard controls, scale bar, and correct attribution. The default camera is centered on Tangub City at a city-wide scale and is never presented as the visitor's location.
- **Place search** for cities, streets, establishments, addresses, and landmarks via Nominatim. Searches run only on submit (no autocomplete), are throttled to respect the public usage policy, and show loading, empty, and retryable error states. Direct `latitude, longitude` input is also supported.
- **Custom pins** — click the pin button, then click the map to drop a marker with a popup showing its name, coordinates, copy button, and directions shortcuts. Pins can be removed from their popup.
- **My Location** — requests browser permission only when clicked, uses the real Geolocation API coordinates (never simulated), draws an accuracy circle and custom marker, and explains denial, unavailable, timeout, unsupported, and insecure-context errors.
- **Driving directions** — search or pick an origin and destination on the map, view the route line with A/B markers, estimated driving time, and distance from OSRM, swap the points, retry failed requests, and clear the route.
- **Responsive layout** — floating side panel on desktop/tablet; scrollable bottom sheet on phones, including 320px-wide screens and short landscape viewports.
- **Accessible interactions** — visible labels, `aria-pressed`/`aria-live` states, keyboard-navigable result lists (arrow keys, Enter, Escape), focus styles, and reduced-motion support.
- **Accounts (Gmail + password)** — separate `login.html` and `signup.html` pages. Only Gmail addresses (`@gmail.com`) are accepted; passwords need at least 8 characters with a letter and a number. Sign-up asks for a full name and a role: **passenger** or **bus driver**. The map itself stays public and fully usable without signing in.
- **Live buses for passengers** — signed-in passengers get a **Live buses** button (with a running-bus count badge) and panel listing every active bus with its plate, driver, speed, and last update time. Buses appear as pulsing markers with plate labels on the map; each popup/list item offers **Directions to bus** and center-on-map.
- **Driver dashboard** — signed-in drivers save a unique bus plate number (4–15 characters), then **Start travel** to share the device's real GPS position with passengers in real time (about every 2–3 seconds, with a heartbeat). Travel can be ended in one tap; ending travel, signing out, closing the tab, or losing GPS stops sharing and takes the bus offline after two minutes without updates.
- **Guest access stays intact** — guests never see bus markers or the live list; account features only appear after sign-in.
- **Graceful fallbacks** — if WebGL is unavailable, the style cannot be fetched, or the vector map fails to start, the page falls back to raster OpenStreetMap tiles and hides the basemap switch. If satellite imagery fails to load, it switches to the street map and explains why with a toast. If the Node account server is not reachable (or the page is opened from `file://`), accounts and live buses fall back to a browser-local demo store.

## Run locally

### With the bundled account + live tracking server (recommended)

Requires Node.js 18 or newer. No `npm install` is needed — `server.js` uses only Node's built-in modules.

```bash
cd map
node server.js
```

Then open <http://localhost:3000>. The server:

- serves the static files (`/` → `index.html`, `/login` → `login.html`, `/signup` → `signup.html`);
- stores accounts and live bus state in `data/db.json` (created automatically; scrypt password hashes, never plain text);
- issues an HttpOnly, SameSite=Lax `wp_session` cookie and exposes a JSON API under `/api` plus Server-Sent Events at `/api/events` for live bus updates;
- blocks direct downloads of `server.js` and the `data/` folder.

Environment options: `PORT` (default `3000`), `COOKIE_SECURE=1` when serving over HTTPS (marks the session cookie `Secure`), `HOST` (default `0.0.0.0`).

> **Deploying live tracking:** browsers only allow geolocation on secure contexts. `http://localhost` and `http://127.0.0.1` are treated as secure; any other host must be served over **HTTPS**, otherwise drivers cannot start travel. Put `server.js` behind a TLS-terminating reverse proxy and set `COOKIE_SECURE=1`.

### As a static page / demo mode

The map, search, satellite imagery, vector overlays, pins, and directions still work from any static server — or even by double-clicking `index.html`. Without `server.js`, the login and sign-up pages switch to **demo mode**: accounts and live buses are stored only in that browser (`localStorage` for users/buses, `sessionStorage` per tab for the signed-in session). Two tabs in the same browser can act as a driver and a passenger, which is handy for trying the feature. `file://` also uses demo mode, and browsers block geolocation there.

From this `map` folder, use any static server, for example:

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
| Show your location | Click the **My Location** button and allow the browser prompt. |
| Get directions | Click the **directions** button, then search for or map-pick the origin and destination. A route appears once both points are set. |
| Use a pin or place as a route point | Open its popup and choose **Directions**. A dropped pin or your current location also offers **Start here** / **Directions from here** to set the origin. |
| Cancel map-pick mode | Press **Esc** or click **Cancel** in the hint. |
| Create an account | Click **Sign in** at the top → **Sign in** / **Create account** page (`signup.html`), or open `/signup`. Choose **Passenger** or **Bus driver** and enter a Gmail address. |
| Sign in | Open `/login` (or click **Sign in** on the map) and enter your Gmail address and password. |
| Driver: set bus plate | Open the account chip → **Driver dashboard**, enter a plate number (e.g. `ABC 1234`), and click **Save**. Plates must be unique among drivers. |
| Driver: go live | In the **Driver dashboard**, click **Start travel** and allow location access. Your bus appears on passengers' maps right away. |
| Driver: end travel | Click **End travel** in the driver dashboard, or sign out. Closing the tab also takes the bus offline. |
| Passenger: see live buses | Click the account chip or the **Live buses** button (count badge shows running buses). Select a bus to fly to it; use the arrow button or popup to get **Directions to bus**. |
| Sign out | Use **Sign out** at the bottom of the account panel, or on the login/sign-up page. |

### Live tracking API (server mode)

All endpoints are JSON under `/api`; driver endpoints require a signed-in driver session. For live bus updates, server mode also opens an SSE stream at `/api/events` (event `buses`), with a 12-second polling fallback in the browser.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | `{ ok: true, service: 'waypoint-api' }` — used to detect server vs. demo mode. |
| `POST /api/auth/signup` | `{ name, email, password, role: 'passenger' \| 'driver' }` → creates account + session. |
| `POST /api/auth/login` | `{ email, password }` → session cookie. |
| `POST /api/auth/logout` | Ends the session (and stops any active travel). |
| `GET /api/auth/me` | Current user, or `401`. |
| `POST /api/driver/bus` | `{ plateNumber }` → sets/changes the driver's bus plate. Blocked while travel is active. |
| `POST /api/driver/travel` | `{ active: true, lat, lng, accuracy?, speed?, heading? }` starts travel; `{ active: false }` ends it. |
| `POST /api/driver/location` | `{ lat, lng, accuracy?, speed?, heading? }` → updates the live position while traveling. |
| `GET /api/buses` | `{ buses: [...] }` — all currently running buses (stale after 2 minutes without updates). |

Running buses expose only public tracking data: driver id, driver name, plate number, coordinates, accuracy, speed (km/h), heading, timestamps, and `active`. Passwords and session tokens are never returned.

## Project structure

```
map/
├── index.html              Map page shell, inline SVG icon sprite, panels and controls
├── login.html              Sign-in page (Gmail + password)
├── signup.html             Sign-up page (name, Gmail, password, passenger / bus driver role)
├── server.js               Optional zero-dependency Node server: static files, account API, live buses, SSE
├── api/
│   └── health              Static probe answered by server.js at `/api/health`; on plain static hosts it returns `waypoint-static` so the app switches to demo mode without a console error
├── data/
│   └── db.json             Local accounts + live bus state (created by server.js; git-ignore in production)
├── css/
│   ├── styles.css          Design tokens, layout, components, live-bus + driver dashboard styles
│   └── auth.css            Login / sign-up page layout and form components
├── js/
│   ├── app.js              Map setup, basemaps/satellite style, tree overlay, search, pins, geolocation, routing, UI wiring
│   ├── backend.js          Account + live bus adapter (Node API client / browser-local demo store)
│   ├── auth.js             Login and sign-up form validation, submit, session banner
│   └── tracking.js         Account chip, live bus list + markers, driver dashboard, GPS sharing
├── vendor/
│   ├── leaflet/            Leaflet 1.9.4 JS, CSS, images, license
│   └── maplibre/           MapLibre GL JS 5, Leaflet-MapLibre plugin, CSS, licenses
└── README.md
```

`server.js` and `js/backend.js` validate the same rules on both sides: Gmail-only addresses, password strength, name length, plate format, unique email/plate, and a valid GPS fix to start travel.

## Services and data sources

| Purpose | Service | Notes |
| --- | --- | --- |
| Satellite imagery | [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) (`server.arcgisonline.com`) | Keyless raster tiles used as the base of the default satellite hybrid. Attribution is shown on the map (`Imagery © Esri, Vantor, Earthstar Geographics, and the GIS User Community`). Review Esri's terms before high-volume or commercial use. |
| Vector basemap and overlay | [OpenFreeMap](https://openfreemap.org/) (`tiles.openfreemap.org`, Liberty style) | Free, keyless vector tiles, sprites, glyphs, and style based on [OpenMapTiles](https://openmaptiles.org/) and OpenStreetMap data. The Liberty style is fetched at startup and transformed in memory for satellite hybrid mode; the same style renders the street map. |
| Tree overlay (street mode) | [Overpass API](https://overpass-api.de/) (`overpass-api.de/api/interpreter`) | Queries `natural=tree` nodes for the current view only while the street map is active and zoomed in (`treeMinZoom`). Cached in memory, with backoff and retry on rate limits or errors. Never queried in satellite mode. |
| Raster fallback tiles | [OpenStreetMap](https://www.openstreetmap.org/copyright) (`tile.openstreetmap.org`) | Used only when WebGL or the vector style fails. Served pages send a Referer header; local `file://` pages identify themselves with `X-Requested-With`. Respect the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/). |
| Geocoding | [Nominatim](https://nominatim.org/release-docs/latest/api/Search/) (`nominatim.openstreetmap.org`) | Public instance. Requests are explicit, serialized to roughly one per second, and cached in memory. For production or high volume, use your own Nominatim instance or a commercial geocoder. |
| Driving routes | [OSRM](https://project-osrm.org/) demo server (`router.project-osrm.org`) | Demo server with no uptime or accuracy guarantee. Estimates are based on OpenStreetMap road data and do not reflect live traffic. For production, self-host OSRM or use a commercial routing provider. |

No API keys are required.

## Integrating into a website

The folder is self-contained, so you can copy it into your site and link to `map/index.html` (for example, a "Map" link in the navigation). Keeping it as a dedicated page is the simplest option and avoids style collisions with an existing site; if you prefer to inline it, include the contents of `css/styles.css`, the markup from `index.html` (including the SVG sprite), and `js/app.js` plus the `vendor/` files it references.

The default map view (Tangub City, Misamis Occidental at zoom 15.75, shown as `CONFIG.defaultCenter` / `CONFIG.defaultZoom`) is only an initial camera position; it is not presented as the visitor's location. Change those values and `CONFIG.defaultBasemap` (`'satellite'` or `'map'`) in the `CONFIG` section at the top of `js/app.js` to use another default area. Leaflet zoom is one full level higher than the MapLibre zoom used by the vector style (`initialZoom` is reduced by 0.5 on screens narrower than 1000px).

## Limitations

- Driving is the only routing profile exposed in the UI.
- Route distance and duration are OSRM estimates; real travel time varies with traffic and conditions.
- Public Overpass, Nominatim, and OSRM demo endpoints are shared resources and may rate-limit or occasionally be unavailable; the UI surfaces retryable error messages (or silently retries the tree overlay with backoff) when they fail.
- The satellite hybrid overlays OpenStreetMap data on third-party imagery. Labels and POIs reflect what is mapped in OpenStreetMap, so they can be sparser than a commercial maps app, and they are not aligned to or endorsed by the imagery provider.
- Raster OpenStreetMap fallback is only used when the vector map cannot start. Hosted pages need a normal `Referrer-Policy` (the page sets `strict-origin-when-cross-origin`) for raster tiles; local `file://` viewing uses the identified-fetch fallback.
- Browser geolocation accuracy depends on the device, GPS/Wi-Fi, and permissions. The page shows the reported accuracy radius and shares the device's real position — passenger live tracking is only as fresh as the driver's device and connection.
- Accounts use Gmail addresses as usernames but do not verify ownership of the address (no email confirmation or password reset flow). Use the bundled server for demos and small deployments; for production, add email verification, password reset, rate limiting, HTTPS, and a proper database.
- Live buses are ephemeral: they live in memory/storage and disappear after 2 minutes without location updates (or immediately when the driver ends travel, signs out, or closes the tab in server mode).

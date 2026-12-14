# Weather-Aware Truck Routing

**Live app: https://map-routing-five.vercel.app/**


A React + Django app that helps a truck driver choose the safest route between two places, based on the forecast weather along each route, the load weight and the travel time.

Enter an origin, a destination, a departure time and a load. The app finds three truck routes, checks the forecast at checkpoints every 10, 25 or 50 miles **for the time the truck will actually be there**, scores each checkpoint against the risk and load rules, and recommends a route. Routes, checkpoints, ETAs and a 0–48 hour corridor weather map are shown together on the map.

## Stack

| Part | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, MapLibre GL 6 |
| Backend | Django 6, Django REST Framework, httpx |
| Routing and geocoding | [OpenRouteService](https://openrouteservice.org) `driving-hgv` (truck profile) |
| Weather | [Open-Meteo](https://open-meteo.com) hourly forecast (no key needed) |
| Base maps | OpenFreeMap (Day), CARTO Dark Matter (Night), Esri World Imagery (Satellite) |

## How it works

### 1. Three routes
`planner/services/alternatives.py`

The app asks ORS for alternative truck routes. ORS only offers alternatives on trips up to about 100 km, so for longer trips the app makes its own: it sends the route through a point offset to each side of the fastest route (at 50%, then 35% and 65% of the way). A candidate is dropped if more than 80% of it overlaps a route already chosen, or if it takes more than 1.6× the fastest time. The result is up to three genuinely different corridors.

### 2. Checkpoints and ETAs
`planner/services/ors.py`, `planner/services/analysis.py`

Each ORS step's duration is spread over its coordinates in proportion to distance, which gives a travel time at every point on the line. Highway and city speeds stay separate, so ETAs are not just distance ÷ average speed. Checkpoints sit at mile 0, every N miles and at the destination. Each one gets an ETA by interpolating along that timeline.

### 3. Weather at the ETA
`planner/services/weather.py`

Open-Meteo is queried for many points in one request (comma-separated coordinates). Values are linearly interpolated between hours to each checkpoint's exact ETA. Rain is `rain + showers` in in/h, snow is `snowfall` in in/h, and wind is the sustained 10 m speed in mph. Each point's forecast is cached separately, so the plan request and the heatmap request share data.

### 4. Risk rules
`planner/services/risk.py` (all thresholds unit-tested)

| Condition | Low | Moderate | High | Severe | No Travel |
| --- | --- | --- | --- | --- | --- |
| Wind (mph) | < 25 | 25–34 | 35–44 | 45–54 | ≥ 55 |
| Rain (in/h) | < 0.10 | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | > 1.00 |
| Snow (in/h) | < 0.5 | 0.5–1.0 | 1.0–2.0 | 2.0–3.0 | > 3.0 |

Load rules: 45–54 mph with a load over 30,000 lb is **No Travel**, and 35–44 mph with a load over 40,000 lb is **Severe**. A checkpoint's level is the worst of wind, rain and snow.

Decisions where the brief leaves room for interpretation:
- **Shared edges** (for example, 0.25 appears in both Moderate and High) go to the higher band. The exception is the top of Severe, where the table says No Travel starts *above* 1.00 / 3.0, so exactly 1.00 in/h rain is still Severe.
- **Exactly 30,000 or 40,000 lb** does not trigger the load rules, because the brief says "> 30,000" and "> 40,000".
- **Miles per level:** each stretch between two checkpoints takes the *worse* of its two end levels. Weather is only known at the checkpoints, and for a safety decision it is better to overstate a stretch than to understate it.

### 5. Recommendation
`planner/services/recommend.py`

Routes are ranked lexicographically, exactly in the brief's order:

0. Fewest **No Travel** miles. This is not in the brief's list, but a route crossing No Travel conditions should never beat one that doesn't.
1. Fewest **Severe** miles
2. Fewest **High** miles
3. Lowest **average risk** (distance-weighted, Low = 0 … No Travel = 4)
4. Shortest **travel time**

The UI shows the trade-off for the pick, for example `−250 mi severe · +2h 33m`.

### 6. Corridor heatmap and the 0–48 h slider
`planner/services/planner.py`, `frontend/src/map/*`

The backend samples a grid of points along and around every route (snapped to a lattice, so overlapping routes don't add duplicates, and capped at 360 points) and returns all 49 hourly values per point in one response. **The slider never fetches anything.** Moving it:
- **Field style:** paints one pixel per grid cell with the layer's color scale, then smooths it into a MapLibre image source (about 1 ms per hour).
- **Glow style:** changes only which property the GPU heatmap reads. No data is uploaded.

Layers: weather risk (with load rules applied), wind, rain, snow, cloud cover and temperature.

**Animated weather** (can be switched off): wind streamlines that drift through the interpolated wind field, with a small divergence-free swirl so they curl like real gusty flow; a few clouds at the wettest or most overcast spots; rain and snow falling beneath them. Particles are capped, and the animation pauses when the tab is hidden and respects `prefers-reduced-motion`.

## API

| Method | Path | Body / query | Returns |
| --- | --- | --- | --- |
| GET | `/api/health/` | | `{status}` |
| GET | `/api/geocode/?q=` | text | up to 6 places (US, Canada, Mexico) |
| POST | `/api/plan/` | `{origin:{lat,lon}, destination:{lat,lon}, departure, load_lb, interval_mi}` (10/25/50 or custom 5–100) | ranked routes with geometry, timeline, checkpoints and risk totals |
| POST | `/api/heatmap/` | same as `/plan/` | `{start, hours, cells:[{lon, lat, risk[], wind[], wind_dir[], rain[], snow[], temp[], cloud[]}]}` |

Validation: departure must be between now and 7 days ahead (keeps ETA + 48 h inside the forecast range), load must be 0–80,000 lb, and the checkpoint interval can be one of the 10, 25 or 50 mile presets or any custom value from 5 to 100 miles.

## External API notes

- **OpenRouteService** now lives at `api.heigit.org` (`/openrouteservice/v2/directions`, `/pelias/v1/autocomplete`); `api.openrouteservice.org` was retired on 2026-11-24. The base URL can be overridden with `ORS_BASE_URL`.
- Requests avoid `continue_straight` and unlimited snap radiuses. Either one pushes ORS off its fast preprocessed graph, and a cross-country truck route then takes about 60 s instead of 1 s.
- Detour via points can make ORS drive out to a road and turn back, so any such out-and-back spur longer than 1.5 mi is cut out of the geometry, and its distance and time are subtracted.
- **Open-Meteo**'s free tier counts every location as one call: 600 per minute, 5,000 per hour and 10,000 per day. Points are snapped to a 0.05° grid (about the forecast models' resolution), so checkpoints, overlapping routes and the heatmap share fetches, and the heatmap is capped at 220 points. A long trip costs about 300 calls, and a repeat within 30 minutes costs none. For heavier use, set `OPEN_METEO_URL` to the customer API and add `OPEN_METEO_API_KEY`.

## Architecture and scaling

- **Stateless API.** Both endpoints take the full trip, so any instance can serve any request and the app scales horizontally behind a load balancer.
- **One cache layer** for routes (1 h), forecasts (30 min) and geocoding (24 h). It uses process memory by default and **Redis when `REDIS_URL` is set**, which all instances then share. A heatmap request made right after a plan request costs no extra ORS calls.
- **Batched, parallel upstream calls.** Up to 100 forecast points go in one request, batches and detour routes run in parallel, and parallel detour requests are capped at two to respect ORS's rate limit.
- **Rate limiting.** 15 requests/min per IP for `/plan/` and `/heatmap/`, and 120/min for everything else (configurable).
- **Frontend.** MapLibre gets its own long-cached bundle chunk, and the map is updated in place: sources get new data and paint properties change, with no remounts.

## Run locally

```bash
# Backend
cd backend
cp .env.example .env          # add your ORS_API_KEY
uv sync
uv run python manage.py runserver

# Frontend (second terminal)
cd frontend
cp .env.example .env.local    # VITE_API_URL=http://localhost:8000
npm install
npm run dev                   # http://localhost:5173
```

Tests: `cd backend && uv run pytest` (63 tests: risk bands, load rules, checkpoint spacing, ETAs, mile attribution, ranking, route overlap, and API validation and error responses with the upstream services stubbed).

Quality checks: `cd backend && uvx ruff check . && uvx ruff format --check .`, and `cd frontend && npm run lint && npm run build` (oxlint and a strict TypeScript build).

## Deploy

- **API on Railway:** set the service root to `backend/`. The `Dockerfile` and `railway.json` (health check `/api/health/`) are included. Set `ORS_API_KEY`, `DJANGO_SECRET_KEY`, `DJANGO_DEBUG=false`, `DJANGO_ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS` (your Vercel URL) and, optionally, `REDIS_URL`.
- **Frontend on Vercel:** set the root to `frontend/` (the Vite preset is detected automatically) and set `VITE_API_URL` to the Railway URL.

- **Everything on Vercel (no card needed):** import the repo at the repository root (not `frontend/`). `vercel.json` builds the Vite app and serves Django as a serverless function through `api/index.py` (60 s limit, enough for coast-to-coast plans). Set `ORS_API_KEY`, `DJANGO_SECRET_KEY`, `DJANGO_DEBUG=false` and `DJANGO_ALLOWED_HOSTS=.vercel.app`, and leave `VITE_API_URL` empty so the app calls its own `/api`. The cache is per function instance unless `REDIS_URL` is set.

## Project layout

```
backend/
  config/settings.py            environment-driven settings, cache, throttling
  planner/views.py              thin DRF views
  planner/serializers.py        input validation
  planner/services/             all domain logic, no Django imports except cache/settings
    ors.py  alternatives.py  weather.py  analysis.py  risk.py  recommend.py  planner.py  geo.py
  planner/tests/test_logic.py
frontend/src/
  api/          typed client and response types
  components/   sidebar (form, results, checkpoints), forecast bar, map controls
  map/          MapView, GeoJSON builders, field layer, weather animation, palettes, base map styles
design/         design mockups and screenshots from the design review
```

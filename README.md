# CampusConnect

CampusConnect contains a React event directory in `frontend/` and a Flask API
in `backend/`. The API reads and writes the existing Supabase `events` and
`registrations` tables.

## Supabase setup

Before running the app, execute
[`backend/supabase/atomic_event_workflows.sql`](backend/supabase/atomic_event_workflows.sql)
in the Supabase SQL editor. It adds a uniqueness index and database functions
that serialize registration, cancellation, and capacity/status updates using
the event row lock. This prevents duplicate registrations, overbooking, and
registration after closure across simultaneous API requests. The index setup
will stop with an explanatory error if duplicate user/event registrations
already exist; resolve those duplicates and run the script again.

The app uses only the columns already selected by the API:
`events(id, organizer_id, title, capacity, status)` and
`registrations(id, user_id, event_id, created_at)`. Event deletion is an
archive (`status = archived`) to retain registration history. Since no profile
table or profile columns were provided, rosters show student UUIDs rather than
names or email addresses. Event date, location, description, and category are
also not persisted.

## Run locally

1. Create `backend/.env` from `backend/.env.example` and set `SUPABASE_URL`
   and `SUPABASE_KEY`. For this no-auth API, `SUPABASE_KEY` must be the
   Supabase `service_role` key (server-side only), or the database must have
   equivalent policies granting the API operations. Never put this key in
   frontend environment variables.
2. Install and run the API:

   ```powershell
   cd E:\CampusConnect\backend
   python -m pip install -r requirements.txt
   python app.py
   ```

The local API listens on `http://127.0.0.1:8001/`.

3. Configure and run the React frontend in another terminal:

   ```powershell
   cd E:\CampusConnect\frontend
   Copy-Item .env.example .env
   # Edit .env and set VITE_API_BASE_URL=http://127.0.0.1:8001 for local API development.
   npm install
   npm run dev
   ```

The frontend opens at the Vite URL printed in the terminal. Set
`VITE_API_BASE_URL` to the deployed Flask API URL when building for deployment.
The directory polls for updates every 12 seconds and refreshes when the browser
tab becomes active.

The student workspace has Discover, My registrations, and Saved events pages.
Students can search, filter and sort listings, switch grid/list layouts, open
event details, and bookmark events locally. The organizer workspace has an
overview with live registration/fill metrics and recent signups, plus an event
studio for editing listings, managing status, and opening rosters.

There is intentionally no authentication. Users must provide their student
or organizer UUID manually. Organizer UUIDs are for filtering and association
only; the API does not enforce ownership. Do not expose this no-auth API to
untrusted users or use it for private data.

## Deploy the frontend to Vercel

Import this repository into Vercel and set the project **Root Directory** to
`frontend` (leave “Include files outside the root directory” disabled). Vercel
uses `frontend/vercel.json` for the Vite build, `dist` output, and SPA history
fallback. First deploy the Flask service from `render.yaml` as a Render
Blueprint, then confirm its `/` endpoint returns the `CampusConnect API` JSON
health response.
Then set this environment variable for Production (and Preview if those
deployments should use the API). It must be the **Flask API service URL**, not
the public frontend URL:

```text
VITE_API_BASE_URL=https://campusconnect-api.onrender.com
```

If Render assigns a different service URL, use that exact URL instead. The
frontend URL should serve the CampusConnect page; the API URL should return JSON
at `/` and JSON event data at `/api/events`. Redeploy the frontend after adding
or changing the variable. Production builds require the API URL to use HTTPS.
Keep `SUPABASE_URL` and `SUPABASE_KEY` only in Render's backend environment; do
not add them to Vercel.

## Deploy to Render

Create a new Blueprint instance from this repository and Render will use
`render.yaml`. Set `SUPABASE_URL` and `SUPABASE_KEY` as secret environment
variables when prompted. Render installs the Python dependencies from
`backend/requirements.txt`, starts the app with Gunicorn, and checks `/` for
health. Build `frontend/` with `npm run build` and deploy its `dist/` directory
to a static host; configure `VITE_API_BASE_URL` to the Render API URL at build
time.

Do not commit `.env` files or put credentials in the repository. The example
environment file contains placeholders only.

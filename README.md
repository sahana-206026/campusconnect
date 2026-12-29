# CampusConnect API

This repository contains the Flask API in `backend/`. It uses Supabase for its
data store.

## Run locally

1. Create `backend/.env` from `backend/.env.example`.
2. Set `SUPABASE_URL` and `SUPABASE_KEY` to the values for your Supabase
   project.
3. Install and run the API:

   ```powershell
   cd backend
   python -m pip install -r requirements.txt
   python app.py
   ```

The local API listens on `http://127.0.0.1:8001/`.

## Deploy to Render

Create a new Blueprint instance from this repository and Render will use
`render.yaml`. Set `SUPABASE_URL` and `SUPABASE_KEY` as secret environment
variables when prompted. Render installs the Python dependencies from
`backend/requirements.txt`, starts the app with Gunicorn, and checks `/` for
health.

Do not commit `.env` files or put credentials in the repository. The example
environment file contains placeholders only.

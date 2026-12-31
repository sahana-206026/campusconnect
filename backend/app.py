import os
from uuid import UUID

from dotenv import load_dotenv
from flask import Flask, jsonify, request
from postgrest.exceptions import APIError
from supabase import Client, create_client

from pathlib import Path

load_dotenv(Path(__file__).resolve().parent / ".env")

app = Flask(__name__)

supabase_url = os.environ.get("SUPABASE_URL")
supabase_key = os.environ.get("SUPABASE_KEY")
if not supabase_url or not supabase_key:
    raise RuntimeError("SUPABASE_URL and SUPABASE_KEY must be configured")

supabase: Client = create_client(
    supabase_url,
    supabase_key,
)


@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
    return response


def is_uuid(value):
    if not isinstance(value, str):
        return False
    try:
        UUID(value)
        return True
    except ValueError:
        return False


@app.errorhandler(APIError)
def handle_database_error(error):
    code = getattr(error, "code", None)
    message = str(getattr(error, "message", "") or "")
    if code == "23505":
        return jsonify(error="Registration already exists"), 409
    if code == "23514":
        if "at capacity" in message.lower():
            return jsonify(error="Event is at capacity"), 409
        return jsonify(error="Event capacity cannot be lower than its registrations"), 409
    if code == "55000":
        return jsonify(error="Registration is closed for this event"), 409
    if code == "23503":
        if message.lower() == "event not found":
            return jsonify(error="Event not found"), 404
        return jsonify(error="Referenced user or event does not exist"), 400
    if code == "42501":
        return jsonify(
            error=(
                "Database permission denied. Check that the Render backend uses "
                "the Supabase service_role key in SUPABASE_KEY and that the "
                "registrations table permits this operation."
            )
        ), 500
    if code in {"PGRST202", "42883"}:
        return jsonify(
            error=(
                "The atomic event database function is missing or has a "
                "different signature. Run backend/supabase/atomic_event_workflows.sql "
                "in the Supabase SQL editor."
            )
        ), 500
    if code == "42804":
        return jsonify(
            error=(
                "The atomic event database function return types do not match "
                "the registrations table. Check the registrations column types "
                "and update the SQL function before retrying."
            )
        ), 500

    app.logger.error("Database request failed (code=%s, message=%s)", code, message)
    return jsonify(error="Database request failed"), 500


@app.get("/")
def index():
    return jsonify(
        service="CampusConnect API",
        endpoints=[
            "GET /api/events",
            "GET /api/events/<id>",
            "POST /api/events",
            "PATCH /api/events/<id>",
            "POST /api/registrations",
            "DELETE /api/registrations",
            "GET /api/me/registrations?user_id=<uuid>",
            "GET /api/events/<id>/registrations",
        ],
    )


@app.get("/api/events")
def list_events():
    response = (
        supabase.table("events")
        .select("id,organizer_id,title,capacity,status")
        .execute()
    )
    return jsonify(response.data)


@app.get("/api/events/<event_id>")
def get_event(event_id):
    if not is_uuid(event_id):
        return jsonify(error="event id must be a UUID"), 400

    response = (
        supabase.table("events")
        .select("id,organizer_id,title,capacity,status")
        .eq("id", event_id)
        .limit(1)
        .execute()
    )
    if not response.data:
        return jsonify(error="Event not found"), 404
    return jsonify(response.data[0])


def valid_capacity(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


@app.post("/api/events")
def create_event():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="Request body must be a JSON object"), 400

    organizer_id = payload.get("organizer_id")
    title = payload.get("title")
    capacity = payload.get("capacity")
    if not is_uuid(organizer_id):
        return jsonify(error="organizer_id must be a UUID"), 400
    if not isinstance(title, str) or not title.strip():
        return jsonify(error="title is required"), 400
    if not valid_capacity(capacity):
        return jsonify(error="capacity must be a positive integer"), 400

    response = (
        supabase.table("events")
        .insert(
            {
                "organizer_id": organizer_id,
                "title": title.strip(),
                "capacity": capacity,
                "status": "open",
            }
        )
        .select("id,organizer_id,title,capacity,status")
        .execute()
    )
    if not response.data:
        return jsonify(error="Unable to confirm event creation"), 500
    return jsonify(response.data[0]), 201


@app.patch("/api/events/<event_id>")
def update_event(event_id):
    if not is_uuid(event_id):
        return jsonify(error="event id must be a UUID"), 400
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="Request body must be a JSON object"), 400

    title = payload.get("title")
    capacity = payload.get("capacity")
    status = payload.get("status")
    if not isinstance(title, str) or not title.strip():
        return jsonify(error="title is required"), 400
    if not valid_capacity(capacity):
        return jsonify(error="capacity must be a positive integer"), 400
    if status not in {"open", "closed", "archived"}:
        return jsonify(error="status must be open, closed, or archived"), 400

    response = supabase.rpc(
        "update_event_safely",
        {
            "p_event_id": event_id,
            "p_title": title.strip(),
            "p_capacity": capacity,
            "p_status": status,
        },
    ).execute()
    if not response.data:
        return jsonify(error="Event not found"), 404
    row = response.data[0] if isinstance(response.data, list) else response.data
    return jsonify(row)


@app.route("/api/registrations", methods=["POST", "DELETE"])
def create_registration():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="Request body must be a JSON object"), 400

    user_id = payload.get("user_id")
    event_id = payload.get("event_id")
    if not is_uuid(user_id) or not is_uuid(event_id):
        return jsonify(error="user_id and event_id must be UUIDs"), 400

    rpc_name = (
        "register_for_event_safely"
        if request.method == "POST"
        else "cancel_registration_safely"
    )
    response = supabase.rpc(
        rpc_name,
        {"p_user_id": user_id, "p_event_id": event_id},
    ).execute()
    if not response.data:
        if request.method == "DELETE":
            return jsonify(error="Registration not found"), 404
        app.logger.error("Database did not return the created registration")
        return jsonify(error="Unable to confirm registration"), 500
    row = response.data[0] if isinstance(response.data, list) else response.data
    return jsonify(row), 201 if request.method == "POST" else 200


@app.get("/api/me/registrations")
def list_user_registrations():
    user_id = request.args.get("user_id")
    if not is_uuid(user_id):
        return jsonify(error="user_id query parameter must be a UUID"), 400

    response = (
        supabase.table("registrations")
        .select("id,user_id,event_id,created_at")
        .eq("user_id", user_id)
        .execute()
    )
    return jsonify(response.data)


@app.get("/api/events/<event_id>/registrations")
def list_event_registrations(event_id):
    if not is_uuid(event_id):
        return jsonify(error="event id must be a UUID"), 400

    event_response = (
        supabase.table("events")
        .select("id")
        .eq("id", event_id)
        .limit(1)
        .execute()
    )
    if not event_response.data:
        return jsonify(error="Event not found"), 404

    response = (
        supabase.table("registrations")
        .select("id,user_id,created_at")
        .eq("event_id", event_id)
        .execute()
    )
    return jsonify(response.data)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "8001")), debug=False)
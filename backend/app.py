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
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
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
    if code == "23505":
        return jsonify(error="Registration already exists"), 409
    if code == "23503":
        return jsonify(error="Referenced user or event does not exist"), 400

    app.logger.error("Database request failed (code=%s)", code)
    return jsonify(error="Database request failed"), 500


@app.get("/")
def index():
    return jsonify(
        service="CampusConnect API",
        endpoints=[
            "GET /api/events",
            "GET /api/events/<id>",
            "POST /api/registrations",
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


@app.post("/api/registrations")
def create_registration():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="Request body must be a JSON object"), 400

    user_id = payload.get("user_id")
    event_id = payload.get("event_id")
    if not is_uuid(user_id) or not is_uuid(event_id):
        return jsonify(error="user_id and event_id must be UUIDs"), 400

    event_response = (
        supabase.table("events")
        .select("id,capacity")
        .eq("id", event_id)
        .limit(1)
        .execute()
    )
    if not event_response.data:
        return jsonify(error="Event not found"), 404

    existing = (
        supabase.table("registrations")
        .select("id")
        .eq("user_id", user_id)
        .eq("event_id", event_id)
        .limit(1)
        .execute()
    )
    if existing.data:
        return jsonify(error="User is already registered for this event"), 409

    capacity = event_response.data[0].get("capacity")
    if capacity is not None:
        registrations = (
            supabase.table("registrations")
            .select("id", count="exact")
            .eq("event_id", event_id)
            .execute()
        )
        if registrations.count is None:
            app.logger.error("Database did not return the registration count")
            return jsonify(error="Unable to verify event capacity"), 500
        if registrations.count >= capacity:
            return jsonify(error="Event is at capacity"), 409

    response = (
        supabase.table("registrations")
        .insert({"user_id": user_id, "event_id": event_id})
        .select("id,user_id,event_id,created_at")
        .execute()
    )
    if not response.data:
        app.logger.error("Database did not return the created registration")
        return jsonify(error="Unable to confirm registration"), 500
    return jsonify(response.data[0]), 201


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
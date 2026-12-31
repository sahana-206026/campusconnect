import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

os.environ["SUPABASE_URL"] = "https://example.supabase.co"
os.environ["SUPABASE_KEY"] = "test-key"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app as backend


ORGANIZER_ID = "0f152f14-c64b-4a2d-b223-cc90a9cc2a01"
STUDENT_ID = "ec09f461-1788-47d7-a133-c1b8c2f35d8e"
EVENT_ID = "3175c713-c611-4097-a6a1-f3dca55cf5fb"


class EventApiTests(unittest.TestCase):
    def setUp(self):
        self.client = backend.app.test_client()
        self.supabase = Mock()
        self.previous_supabase = backend.supabase
        backend.supabase = self.supabase

    def tearDown(self):
        backend.supabase = self.previous_supabase

    def test_create_event_uses_existing_event_columns(self):
        event = {
            "id": EVENT_ID,
            "organizer_id": ORGANIZER_ID,
            "title": "Build night",
            "capacity": 40,
            "status": "open",
        }
        builder = Mock()
        builder.insert.return_value = builder
        builder.select.return_value = builder
        builder.execute.return_value = SimpleNamespace(data=[event])
        self.supabase.table.return_value = builder

        response = self.client.post(
            "/api/events",
            json={"organizer_id": ORGANIZER_ID, "title": " Build night ", "capacity": 40},
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json(), event)
        builder.insert.assert_called_once_with(
            {
                "organizer_id": ORGANIZER_ID,
                "title": "Build night",
                "capacity": 40,
                "status": "open",
            }
        )

    def test_update_event_uses_atomic_database_function(self):
        event = {
            "id": EVENT_ID,
            "organizer_id": ORGANIZER_ID,
            "title": "Updated night",
            "capacity": 50,
            "status": "closed",
        }
        self.supabase.rpc.return_value.execute.return_value = SimpleNamespace(data=[event])

        response = self.client.patch(
            f"/api/events/{EVENT_ID}",
            json={"title": "Updated night", "capacity": 50, "status": "closed"},
        )

        self.assertEqual(response.status_code, 200)
        self.supabase.rpc.assert_called_once_with(
            "update_event_safely",
            {
                "p_event_id": EVENT_ID,
                "p_title": "Updated night",
                "p_capacity": 50,
                "p_status": "closed",
            },
        )

    def test_registration_and_deregistration_use_atomic_functions(self):
        registration = {
            "id": "52101c1b-cd63-4ae3-85e3-7caf821af134",
            "user_id": STUDENT_ID,
            "event_id": EVENT_ID,
            "created_at": "2026-12-30T12:00:00+00:00",
        }
        self.supabase.rpc.return_value.execute.return_value = SimpleNamespace(data=[registration])

        create_response = self.client.post(
            "/api/registrations",
            json={"user_id": STUDENT_ID, "event_id": EVENT_ID},
        )
        delete_response = self.client.delete(
            "/api/registrations",
            json={"user_id": STUDENT_ID, "event_id": EVENT_ID},
        )

        self.assertEqual(create_response.status_code, 201)
        self.assertEqual(delete_response.status_code, 200)
        self.assertEqual(
            [call.args[0] for call in self.supabase.rpc.call_args_list],
            ["register_for_event_safely", "cancel_registration_safely"],
        )

    def test_invalid_registration_uuid_is_rejected_before_database_call(self):
        response = self.client.post(
            "/api/registrations",
            json={"user_id": "not-a-uuid", "event_id": EVENT_ID},
        )

        self.assertEqual(response.status_code, 400)
        self.supabase.rpc.assert_not_called()

    def test_event_update_rejects_unknown_status(self):
        response = self.client.patch(
            f"/api/events/{EVENT_ID}",
            json={"title": "Build night", "capacity": 40, "status": "pending"},
        )

        self.assertEqual(response.status_code, 400)
        self.supabase.rpc.assert_not_called()

    def test_full_event_registration_returns_conflict(self):
        self.supabase.rpc.return_value.execute.side_effect = backend.APIError(
            {"code": "23514", "message": "Event is at capacity"}
        )

        response = self.client.post(
            "/api/registrations",
            json={"user_id": STUDENT_ID, "event_id": EVENT_ID},
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json(), {"error": "Event is at capacity"})

    def test_registration_preflight_allows_json_post_from_browser(self):
        response = self.client.options(
            "/api/registrations",
            headers={
                "Origin": "https://campusconnect.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Access-Control-Allow-Origin"], "*")
        self.assertIn("POST", response.headers["Access-Control-Allow-Methods"])
        self.assertIn("Content-Type", response.headers["Access-Control-Allow-Headers"])

    def test_registration_reports_missing_atomic_function(self):
        self.supabase.rpc.return_value.execute.side_effect = backend.APIError(
            {"code": "PGRST202", "message": "Could not find function in schema cache"}
        )

        response = self.client.post(
            "/api/registrations",
            json={"user_id": STUDENT_ID, "event_id": EVENT_ID},
        )

        self.assertEqual(response.status_code, 500)
        self.assertIn("atomic event database function is missing", response.get_json()["error"])
        self.assertIn("atomic_event_workflows.sql", response.get_json()["error"])

    def test_registration_reports_database_permission_error(self):
        self.supabase.rpc.return_value.execute.side_effect = backend.APIError(
            {"code": "42501", "message": "new row violates row-level security policy"}
        )

        response = self.client.post(
            "/api/registrations",
            json={"user_id": STUDENT_ID, "event_id": EVENT_ID},
        )

        self.assertEqual(response.status_code, 500)
        self.assertIn("service_role key", response.get_json()["error"])


if __name__ == "__main__":
    unittest.main()

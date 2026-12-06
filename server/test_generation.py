import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from google.genai import types
from httpx2 import ReadTimeout

from server import generation


from server.test_workspace import SIMPLE

OUTPUT = json.dumps(SIMPLE)


class DashboardGenerationTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {
            "GEMINI_API_KEY": "fixture",
            "OPENAI_API_KEY": "fixture",
            "GROQ_API_KEY": "fixture",
        }, clear=True)
        environment.start()
        self.addCleanup(environment.stop)

    @patch("server.generation.genai.Client")
    def test_gemini_requests_native_schema_and_bounds_output(self, client):
        models = client.return_value.__enter__.return_value.models
        models.generate_content.return_value = SimpleNamespace(
            text=OUTPUT,
            candidates=[SimpleNamespace(finish_reason=types.FinishReason.STOP)],
        )
        self.assertEqual(generation.generate_workspace("fixture prompt", {}).title, SIMPLE["title"])
        options = client.call_args.kwargs["http_options"]
        self.assertEqual(options.timeout, 75000)
        self.assertEqual(options.retry_options.attempts, 1)
        request = models.generate_content.call_args.kwargs
        self.assertEqual(request["model"], "gemini-4-hydrogen")
        self.assertEqual(request["config"].max_output_tokens, 8192)
        self.assertFalse(request["config"].automatic_continuation)
        self.assertEqual(request["config"].response_mime_type, "application/json")
        self.assertIn("components", request["config"].response_json_schema["properties"])

    @patch("server.generation.OpenAI")
    @patch("server.generation.Groq")
    def test_optional_providers_use_model_override_without_retries(self, groq, openai):
        for provider, client in (("groq", groq), ("openai", openai)):
            with self.subTest(provider=provider), patch.dict(
                os.environ, {"DASHBOARD_PROVIDER": provider, "DASHBOARD_MODEL": "custom-model"}
            ):
                complete = client.return_value.__enter__.return_value.chat.completions.create
                complete.return_value = SimpleNamespace(
                    choices=[SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=OUTPUT))]
                )
                self.assertEqual(generation.generate_workspace("fixture prompt", {}).title, SIMPLE["title"])
                self.assertEqual(client.call_args.kwargs["max_retries"], 0)
                self.assertEqual(complete.call_args.kwargs["model"], "custom-model")
                self.assertEqual(complete.call_args.kwargs["response_format"], {"type": "json_object"})

    @patch("server.generation.genai.Client")
    def test_failure_statuses_and_messages(self, client):
        complete = client.return_value.__enter__.return_value.models.generate_content
        quota = RuntimeError("private error details")
        quota.code = 429
        cases = ((quota, 429), (ReadTimeout("private details"), 504), (RuntimeError("private details"), 502))
        for error, status in cases:
            with self.subTest(status=status):
                complete.side_effect = error
                with self.assertRaises(generation.DashboardGenerationError) as failure:
                    generation.generate_workspace("fixture prompt", {})
                self.assertEqual(failure.exception.status_code, status)
                self.assertNotIn("private", str(failure.exception))

    @patch("server.generation.genai.Client")
    def test_incomplete_invalid_json_and_html_are_rejected(self, client):
        complete = client.return_value.__enter__.return_value.models.generate_content
        for reason, output in (
            (types.FinishReason.MAX_TOKENS, OUTPUT),
            (types.FinishReason.STOP, ""),
            (types.FinishReason.STOP, '{"error": "generation failed"}'),
            (types.FinishReason.STOP, "<script>noop()</script>"),
        ):
            with self.subTest(reason=reason, output=output):
                complete.return_value = SimpleNamespace(
                    text=output, candidates=[SimpleNamespace(finish_reason=reason)]
                )
                with self.assertRaises(generation.DashboardGenerationError) as failure:
                    generation.generate_workspace("fixture prompt", {})
                self.assertEqual(failure.exception.status_code, 502)

    @patch("server.generation.genai.Client")
    def test_missing_gemini_key_never_uses_another_provider(self, client):
        os.environ.pop("GEMINI_API_KEY")
        with self.assertRaises(generation.DashboardGenerationError) as failure:
            generation.generate_workspace("fixture prompt", {})
        self.assertEqual(failure.exception.status_code, 503)
        client.assert_not_called()

    def test_chat_failure_creates_no_artifact_and_returns_no_open_action(self):
        from fastapi.testclient import TestClient

        with patch.dict(os.environ, {"PYTHON_DOTENV_DISABLED": "1", "TAVILY_API_KEY": "fixture"}):
            from server import main

        client = TestClient(main.app)
        with patch.object(main.agent_app, "invoke", side_effect=generation.DashboardGenerationError(
            429, "Dashboard quota exhausted."
        )):
            response = client.post("/chat", json={"message": "Create a dashboard", "tabs": []})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json(), {
            "kind": "error", "code": "dashboard_failed", "detail": "Dashboard quota exhausted.",
        })
        self.assertEqual(client.get("/dashboard/old.html").status_code, 404)

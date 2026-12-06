import json
import os
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from server.test_workspace import SIMPLE
from server.workspace import parse_workspace
from server.conversation import ConversationError, SessionLimits, Sessions, Turn


SOURCES = [
    {"id": "source-1", "title": "Krishna", "url": "https://example.com/krishna",
     "content": "Krishna was a charioteer. Janmashtami is mentioned.", "extraction_status": "ok"},
    {"id": "source-2", "title": "Shiva", "url": "https://example.com/shiva",
     "content": "Shiva is associated with meditation. Maha Shivaratri is mentioned.", "extraction_status": "ok"},
]
WORKSPACE = parse_workspace(json.dumps(SIMPLE), {})


class ConversationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch.dict(os.environ, {
            "PYTHON_DOTENV_DISABLED": "1", "GROQ_API_KEY": "fixture", "TAVILY_API_KEY": "fixture",
            "FIRECRAWL_API_KEY": "",
        }):
            from server import agent, main
        cls.agent = agent
        cls.main = main

    def setUp(self):
        stack = self.enterContext(ExitStack())
        self.llm = stack.enter_context(patch.object(self.agent, "llm", Mock()))
        self.classifier = self.llm.with_structured_output.return_value.invoke
        self.classifier.return_value = {"intent": "chat"}
        self.tavily = stack.enter_context(patch.object(self.agent, "web_search_tool", Mock()))
        self.tavily.search.return_value = {"results": [
            {"title": "Public fixture", "url": "https://example.org/research?token=secret", "content": "Three public facts."},
        ]}
        stack.enter_context(patch.object(self.agent, "firecrawl_app", None))
        self.generate = stack.enter_context(patch.object(self.agent, "generate_workspace", return_value=WORKSPACE))
        stack.enter_context(patch.object(self.main, "sessions", Sessions(SessionLimits())))
        self.client = TestClient(self.main.app)
        self.llm.invoke.return_value = AIMessage(content="Fixture response.")

    def session(self):
        response = self.client.post("/sessions")
        self.assertEqual(response.status_code, 201)
        return response.json()["session_id"]

    def send(self, message, **values):
        return self.client.post("/chat", json={"message": message, **values})

    def test_user_reported_prompts_answer_the_task_with_the_right_sources(self):
        def answer(messages):
            instruction = messages[0].text
            data = json.loads(messages[1].text)
            records = data["browser_sources"]
            ids = [record["id"] for record in records]
            text = data["user_request"]
            if text == "Summarize source-1":
                self.assertEqual(ids, ["source-1"])
                self.assertIn("Perform the task directly", instruction)
                return AIMessage(content=records[0]["content"].split(".")[0] + ". [source-1]")
            if text == "Compare both sources":
                self.assertEqual(ids, ["source-1", "source-2"])
                return AIMessage(content="Krishna is described as a charioteer, while Shiva is associated with meditation.")
            if text == "What festivals are mentioned in source-2?":
                self.assertEqual(ids, ["source-2"])
                self.assertIn("Maha Shivaratri", records[0]["content"])
                self.assertNotIn("Janmashtami", messages[1].text)
                return AIMessage(content="Maha Shivaratri is mentioned in source-2.")
            if text == "What should I explore next?":
                self.assertEqual(ids, ["source-1", "source-2"])
                self.assertIn("Give recommendations only if", instruction)
                return AIMessage(content="Explore how each source connects religious roles to festival traditions.")
            if text == "Hello":
                self.assertEqual(ids, [])
                return AIMessage(content="Hello! How can I help?")
            self.assertEqual(text, "Explain that again")
            self.assertEqual(ids, ["source-2"])
            self.assertEqual(len(data["conversation_history"]), 1)
            self.assertIn("Maha Shivaratri", data["conversation_history"][0]["assistant"])
            self.assertNotIn("Janmashtami", messages[1].text)
            return AIMessage(content="The Shiva excerpt names the festival Maha Shivaratri.")

        self.llm.invoke.side_effect = answer
        cases = [
            ("Summarize source-1", "analysis", "Krishna was a charioteer"),
            ("Compare both sources", "analysis", "while Shiva"),
            ("What festivals are mentioned in source-2?", "analysis", "Maha Shivaratri"),
            ("What should I explore next?", "analysis", "Explore how"),
            ("Hello", "chat", "Hello!"),
        ]
        for text, intent, expected in cases:
            with self.subTest(prompt=text):
                response = self.send(text, sources=SOURCES)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["kind"], intent)
                self.assertIn(expected, response.json()["response"])
        session = self.session()
        scope = str(uuid4())
        self.send("What festivals are mentioned in source-2?", session_id=session, source_scope=scope, sources=SOURCES)
        follow_up = self.send("Explain that again", session_id=session, source_scope=scope, sources=SOURCES)
        self.assertEqual(follow_up.json()["kind"], "analysis")
        self.assertEqual(follow_up.json()["response"], "The Shiva excerpt names the festival Maha Shivaratri.")
        self.classifier.assert_not_called()
        self.tavily.search.assert_not_called()
        self.generate.assert_not_called()

    def test_history_isolated_across_sessions_and_destroyed_on_reset(self):
        first = self.session()
        second = self.session()
        self.assertNotEqual(first, second)
        self.llm.invoke.return_value = AIMessage(content="Your example preference is teal.")
        self.send("Remember my example preference: teal", session_id=first, intent="chat")
        self.llm.invoke.return_value = AIMessage(content="Teal is the preference you gave earlier.")
        result = self.send("Explain that again", session_id=first)
        self.assertIn("teal", result.json()["response"].lower())
        prior = json.loads(self.llm.invoke.call_args.args[0][1].text)["conversation_history"]
        self.assertIn("teal", prior[0]["assistant"])
        self.assertEqual(self.send("Explain that again", session_id=second).json()["kind"], "clarification")
        self.assertEqual(self.client.post("/sessions/reset", json={"session_id": first}).status_code, 204)
        old = self.send("Explain that again", session_id=first)
        self.assertEqual((old.status_code, old.json()["code"]), (404, "session_expired"))
        self.assertEqual(self.send("Explain that again", session_id=self.session()).json()["kind"], "clarification")

    def test_browser_scope_change_removes_derived_history_even_after_reselecting(self):
        session = self.session()
        original = str(uuid4())
        self.llm.invoke.return_value = AIMessage(content="A derived private detail.")
        self.send("Summarize source-1", session_id=session, source_scope=original, sources=SOURCES)
        self.assertEqual(self.send("Explain that again", session_id=session, sources=[]).json()["kind"], "clarification")
        self.assertEqual(self.send("Explain that again", session_id=session, source_scope=original,
                                   sources=SOURCES).json()["kind"], "clarification")

        self.send("Summarize source-1", session_id=session, source_scope=original, sources=SOURCES)
        result = self.send("What festivals are mentioned in source-2?", session_id=session,
                           source_scope=original, sources=SOURCES)
        self.assertEqual(result.json()["kind"], "analysis")
        data = json.loads(self.llm.invoke.call_args.args[0][1].text)
        self.assertNotIn("derived private detail", str(data["conversation_history"]))
        self.assertEqual([source["id"] for source in data["browser_sources"]], ["source-2"])
        self.assertEqual(self.send("Explain that again", session_id=session, source_scope=str(uuid4()),
                                   sources=SOURCES).json()["kind"], "clarification")

    def test_research_only_then_authorized_dashboards_reuse_results(self):
        session = self.session()
        self.llm.invoke.return_value = AIMessage(content="The result includes three public facts. [research-1]")
        result = self.send("Search the web for the public fixture", session_id=session, sources=SOURCES)
        self.assertEqual(result.json()["kind"], "research")
        self.assertIn("three public facts", result.json()["response"])
        reference = result.json()["research"]["sources"][0]
        self.assertEqual(reference, {"id": "research-1", "title": "Public fixture", "url": "https://example.org/research"})
        self.assertIsNone(result.json()["action"])
        self.assertIsNone(result.json()["workspace"])
        self.assertNotIn("Krishna", self.tavily.search.call_args.args[0])
        research_prompt = json.loads(self.llm.invoke.call_args.args[0][1].text)
        self.assertEqual(research_prompt["browser_sources"], [])
        self.generate.assert_not_called()

        reply = self.send("Explain that again", session_id=session)
        self.assertEqual(reply.json()["kind"], "chat")
        self.assertEqual(reply.json()["research"]["sources"][0]["id"], "research-1")
        dashboard = self.send("Build a dashboard using the previous research", session_id=session)
        self.assertEqual((dashboard.json()["kind"], dashboard.json()["action"]), ("dashboard", "open_workspace"))
        inputs = json.loads(self.generate.call_args.args[0].split("INPUT JSON:\n", 1)[1])
        self.assertEqual(inputs["web_research"]["sources"][0]["excerpt"], "Three public facts.")
        self.tavily.search.assert_called_once()
        isolated = self.send("Build a dashboard using the previous research", session_id=self.session())
        self.assertEqual(isolated.json()["kind"], "clarification")
        unrelated = self.send("Create a dashboard about fictional fruit", session_id=session)
        self.assertEqual(unrelated.json()["kind"], "dashboard")
        self.assertIsNone(unrelated.json()["research"])
        self.tavily.search.assert_called_once()

    def test_explicitly_excluded_source_is_omitted(self):
        result = self.send("Summarize source-1 and ignore source-2", sources=SOURCES)
        self.assertEqual(result.json()["kind"], "analysis")
        sent = json.loads(self.llm.invoke.call_args.args[0][1].text)["browser_sources"]
        self.assertEqual([item["id"] for item in sent], ["source-1"])

    def test_dashboard_does_not_grant_web_access_and_classifier_cannot_grant_it(self):
        result = self.send("Build a dashboard about trees", sources=SOURCES)
        self.assertEqual(result.json()["kind"], "dashboard")
        self.assertIsNone(result.json()["research"])
        self.classifier.return_value = {"intent": "research"}
        decision = self.send("What does it mean to search the web?")
        self.assertEqual(decision.json()["kind"], "clarification")
        self.classifier.assert_called_once()
        self.assertEqual(self.llm.with_structured_output.call_args.kwargs, {"method": "json_schema", "strict": True})
        self.tavily.search.assert_not_called()

    def test_valid_structured_decision_routes_normal_chat(self):
        result = self.send("Tell me a short astronomy fact.")
        self.assertEqual((result.status_code, result.json()["kind"]), (200, "chat"))
        self.classifier.assert_called_once()
        self.assertEqual(result.json()["response"], "Fixture response.")

    def test_conversation_preflight_accepts_extension_and_rejects_web_origin(self):
        def preflight(origin):
            return self.client.options("/sessions/reset", headers={
                "Origin": origin, "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            })

        extension = preflight("chrome-extension://" + "a" * 32)
        self.assertEqual(extension.status_code, 200)
        self.assertTrue(extension.headers["access-control-allow-origin"].startswith("chrome-extension://"))
        webpage = preflight("https://example.com")
        self.assertEqual(webpage.status_code, 400)
        self.assertNotIn("access-control-allow-origin", webpage.headers)

    def test_explicit_mode_skips_classifier_and_negative_web_instruction_wins(self):
        result = self.send("Regional birds", intent="research")
        self.assertEqual(result.json()["kind"], "research")
        second = self.send("Do not search online; use general knowledge", intent="research")
        self.assertEqual(second.json()["kind"], "clarification")
        self.tavily.search.assert_called_once()
        self.classifier.assert_not_called()

    def test_research_about_dashboards_does_not_generate_one(self):
        result = self.send("Research how to create a dashboard")
        self.assertEqual(result.json()["kind"], "research")
        self.assertIsNone(result.json()["action"])
        self.tavily.search.assert_called_once()
        self.generate.assert_not_called()

    def test_optional_firecrawl_preserves_metadata_and_falls_back_to_tavily(self):
        firecrawl = Mock()
        firecrawl.agent.return_value = SimpleNamespace(status="completed", data={"sources": [{
            "title": "Public fixture", "url": "https://example.org/", "excerpt": "One Firecrawl fact.",
        }]})
        with patch.object(self.agent, "firecrawl_app", firecrawl):
            first = self.send("Research the history of the public example")
            self.assertEqual(first.json()["research"]["provider"], "firecrawl")
            self.tavily.search.assert_not_called()
            firecrawl.agent.return_value = SimpleNamespace(status="failed")
            fallback = self.send("Search the web for the public fixture")
        self.assertEqual(fallback.json()["research"]["provider"], "tavily")
        self.tavily.search.assert_called_once()
        self.generate.assert_not_called()

    def test_invalid_classifier_and_unavailable_sources_ask_for_clarification(self):
        self.classifier.return_value = {"intent": "research and dashboard"}
        first = self.send("Can you help with this?")
        self.assertEqual(first.json()["kind"], "clarification")
        self.classifier.side_effect = RuntimeError("provider secret detail")
        self.assertEqual(self.send("Maybe later?").json()["kind"], "clarification")
        self.assertEqual(self.send("Summarize source-9", sources=SOURCES).json()["kind"], "clarification")
        self.tavily.search.assert_not_called()
        self.llm.invoke.assert_not_called()
        self.generate.assert_not_called()

    def test_provider_errors_and_bounded_requests(self):
        self.llm.invoke.side_effect = RuntimeError("private error details")
        result = self.send("Hello")
        self.assertEqual((result.status_code, result.json()["kind"]), (502, "error"))
        self.assertNotIn("private error details", result.text)
        self.tavily.search.return_value = {"results": "provider exception"}
        research = self.send("Search the web for a fixture")
        self.assertEqual((research.status_code, research.json()["code"]), (502, "research_failed"))
        self.assertEqual(self.send("a" * 4001).status_code, 422)
        payload = self.client.post("/chat", content=b"x" * (self.main.MAX_CHAT_BYTES + 1))
        self.assertEqual(payload.status_code, 413)


class SessionStoreTests(unittest.TestCase):
    def test_bounds_expiration_and_reset_during_a_turn(self):
        sessions = Sessions(SessionLimits(turns=2, tokens=512, ttl_seconds=60, max_sessions=2))
        with patch("server.conversation.time.monotonic", return_value=0):
            first = sessions.create()
            for text in ("first", "second", "third"):
                with sessions.turn(first, None) as lease:
                    sessions.remember(first, lease, Turn(text, text, "chat"))
            with sessions.turn(first, None) as lease:
                self.assertEqual([turn.user for turn in lease.turns], ["second", "third"])
                sessions.remember(first, lease, Turn("large", "x" * 1300, "chat"))
                sessions.remember(first, lease, Turn("other", "x" * 420, "chat"))
                self.assertEqual([turn.user for turn in lease.turns], ["other"])
                sessions.reset(first)
                with self.assertRaises(ConversationError):
                    sessions.remember(first, lease, Turn("late", "late", "chat"))
            dormant = sessions.create()
        with patch("server.conversation.time.monotonic", return_value=61):
            with self.assertRaises(ConversationError):
                with sessions.turn(dormant, None):
                    self.fail("Expired session accepted")

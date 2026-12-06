import hashlib
import logging
from typing import Literal

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from langchain_core.messages import HumanMessage
from langsmith import tracing_context
from pydantic import BaseModel, Field, UUID4

from server.agent import app as agent_app
from server.browser_context import ContextLimits, MAX_SOURCES, Source, budget_sources, source_payload
from server.conversation import ConversationError, Intent, SessionLimits, Sessions, Turn
from server.generation import DashboardGenerationError
from server.workspace import Workspace


logger = logging.getLogger(__name__)
context_limits = ContextLimits.from_environment()
sessions = Sessions(SessionLimits.from_environment())
MAX_CHAT_BYTES = 2_000_000


class ApiError(BaseModel):
    kind: Literal["error"] = "error"
    code: str
    detail: str


def error_response(status: int, code: str, detail: str) -> JSONResponse:
    payload = ApiError(code=code, detail=detail)
    return JSONResponse(status_code=status, content=payload.model_dump())


class ChatBodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] != "POST" or scope["path"] not in {
            "/chat", "/sessions", "/sessions/reset"
        }:
            return await self.app(scope, receive, send)

        limit = MAX_CHAT_BYTES if scope["path"] == "/chat" else 2048
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(body) + len(chunk) > limit:
                response = error_response(413, "request_too_large", "The request exceeds the upload limit.")
                return await response(scope, receive, send)
            body.extend(chunk)
            if not message.get("more_body", False):
                break

        async def replay():
            nonlocal body
            if body is not None:
                payload = bytes(body)
                body = None
                return {"type": "http.request", "body": payload, "more_body": False}
            return await receive()

        return await self.app(scope, replay, send)


app = FastAPI(title="Tabchemy Intelligence API")
app.add_middleware(ChatBodyLimit)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"chrome-extension://[a-p]{32}",
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

class TabInfo(BaseModel):
    id: int
    title: str = Field(max_length=300)
    url: str = Field(max_length=2048)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    sources: list[Source] | None = Field(default=None, max_length=MAX_SOURCES)
    tabs: list[TabInfo] | None = Field(default=None, max_length=MAX_SOURCES)
    intent: Intent | None = None
    session_id: UUID4 | None = None
    source_scope: UUID4 | None = None


class SessionResponse(BaseModel):
    session_id: UUID4


class Reference(BaseModel):
    id: str
    title: str
    url: str


class ResearchReference(BaseModel):
    provider: Literal["tavily", "firecrawl"]
    sources: list[Reference]


class ChatResponse(BaseModel):
    kind: Intent
    response: str
    session_id: UUID4 | None = None
    sources: list[Reference] = Field(default_factory=list)
    research: ResearchReference | None = None
    action: Literal["open_workspace"] | None = None
    workspace: Workspace | None = None


@app.exception_handler(RequestValidationError)
async def invalid_request(_request, _error):
    return error_response(422, "invalid_request", "Invalid chat request, session, or source payload.")


@app.get("/context-limits", response_model=ContextLimits)
def get_context_limits():
    return context_limits


@app.post("/sessions", status_code=201, response_model=SessionResponse, responses={503: {"model": ApiError}})
def create_session():
    try:
        return SessionResponse(session_id=sessions.create())
    except ConversationError as error:
        return error_response(error.status, error.code, str(error))


@app.post("/sessions/reset", status_code=204)
def reset_session(request: SessionResponse):
    sessions.reset(request.session_id)
    return Response(status_code=204)


ERROR_STATUSES = {status: {"model": ApiError} for status in (404, 409, 413, 422, 429, 500, 502, 503, 504)}


@app.post("/chat", response_model=ChatResponse, responses=ERROR_STATUSES)
def chat_endpoint(request: ChatRequest):
    message = request.message.strip()
    if not message or message == "AUTO_ANALYZE_INIT":
        return error_response(422, "invalid_message", "Send a message to start analysis. Automatic analysis is disabled.")
    try:
        selected = request.sources
        if selected is None:
            selected = [
                Source(id=f"legacy-{index}", title=tab.title, url=tab.url, extraction_status="legacy")
                for index, tab in enumerate(request.tabs or [], start=1)
            ]
        try:
            sources = budget_sources(selected, context_limits)
        except ValueError:
            return error_response(422, "duplicate_source", "Source IDs must be unique.")
        # Store a fingerprint of the exact consent snapshot, never the raw browser records.
        scope = None
        if sources and request.source_scope:
            scope = hashlib.sha256(f"{request.source_scope}:{source_payload(sources)}".encode()).hexdigest()
        with sessions.turn(request.session_id, scope) as session:
            with tracing_context(enabled=False):
                result = agent_app.invoke({
                    "messages": [HumanMessage(content=message)],
                    "sources": sources,
                    "history": list(session.turns),
                    "requested_intent": request.intent,
                })

            route = result["route"]
            reply = result["messages"][-1].text
            research = result.get("research")
            response = ChatResponse(
                kind=route.intent,
                response=reply,
                session_id=request.session_id,
                sources=[Reference(id=source.id, title=source.title, url=source.url) for source in route.sources],
                research=ResearchReference(
                    provider=research.provider,
                    sources=[Reference(id=item.id, title=item.title, url=item.url) for item in research.sources],
                ) if research else None,
            )
            if route.intent == "dashboard":
                if not isinstance(workspace := result.get("workspace"), Workspace):
                    raise DashboardGenerationError(502, "The provider did not return a validated workspace.")
                response.action = "open_workspace"
                response.workspace = workspace
            if route.intent != "clarification":
                sessions.remember(request.session_id, session, Turn(
                    user=message, assistant=reply, intent=route.intent,
                    source_ids=tuple(source.id for source in route.sources),
                    research=research if result.get("new_research") else None,
                ))
            return response
    except ConversationError as error:
        return error_response(error.status, error.code, str(error))
    except DashboardGenerationError as error:
        return error_response(error.status_code, "dashboard_failed", str(error))
    except Exception as error:
        logger.error("Tabchemy request failed (%s)", type(error).__name__)
        return error_response(500, "unexpected_error", "Tabchemy could not complete the request.")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)

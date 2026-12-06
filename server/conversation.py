import os
import time
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from threading import Lock
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field


Intent = Literal["chat", "analysis", "research", "dashboard", "clarification"]


class ConversationError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


class ResearchSource(BaseModel):
    id: str
    title: str
    url: str
    excerpt: str


class ResearchResult(BaseModel):
    provider: Literal["tavily", "firecrawl"]
    sources: list[ResearchSource]


class SessionLimits(BaseModel):
    turns: int = Field(default=12, ge=1, le=40)
    tokens: int = Field(default=4000, ge=512, le=16000)
    ttl_seconds: int = Field(default=1800, ge=60, le=86400)
    max_sessions: int = Field(default=128, ge=1, le=512)

    @classmethod
    def from_environment(cls) -> "SessionLimits":
        return cls.model_validate({
            "turns": os.getenv("SESSION_MAX_TURNS", "").strip() or 12,
            "tokens": os.getenv("SESSION_HISTORY_TOKENS", "").strip() or 4000,
            "ttl_seconds": os.getenv("SESSION_TTL_SECONDS", "").strip() or 1800,
            "max_sessions": os.getenv("SESSION_MAX_SESSIONS", "").strip() or 128,
        })


@dataclass(frozen=True)
class Turn:
    user: str
    assistant: str
    intent: Intent
    source_ids: tuple[str, ...] = ()
    research: ResearchResult | None = None

    @property
    def estimated_tokens(self) -> int:
        size = len(self.user.encode()) + len(self.assistant.encode())
        if self.research:
            size += len(self.research.model_dump_json().encode())
        return (size + 2) // 3 + 12


@dataclass
class Session:
    expires_at: float
    turns: list[Turn] = field(default_factory=list)
    scope: str | None = None
    busy: bool = False


class Sessions:
    def __init__(self, limits: SessionLimits):
        self.limits = limits
        self._entries: OrderedDict[UUID, Session] = OrderedDict()
        self._lock = Lock()

    def _prune(self, now: float) -> None:
        for key in list(self._entries):
            session = self._entries[key]
            if not session.busy and session.expires_at <= now:
                del self._entries[key]

    def create(self) -> UUID:
        with self._lock:
            now = time.monotonic()
            self._prune(now)
            if len(self._entries) >= self.limits.max_sessions:
                for key, entry in self._entries.items():
                    if not entry.busy:
                        del self._entries[key]
                        break
                else:
                    raise ConversationError(503, "session_capacity", "All chat sessions are busy. Try again shortly.")
            key = uuid4()
            self._entries[key] = Session(now + self.limits.ttl_seconds)
            return key

    def reset(self, key: UUID) -> None:
        with self._lock:
            self._entries.pop(key, None)

    @contextmanager
    def turn(self, key: UUID | None, scope: str | None) -> Iterator[Session]:
        if key is None:
            yield Session(0)
            return
        with self._lock:
            now = time.monotonic()
            self._prune(now)
            session = self._entries.get(key)
            if session is None:
                raise ConversationError(404, "session_expired", "This conversation expired. Start a new chat.")
            if session.busy:
                raise ConversationError(409, "session_busy", "Wait for the current reply before sending another.")
            session.busy = True
            if session.scope != scope:
                session.turns[:] = [turn for turn in session.turns if not turn.source_ids]
                session.scope = scope
            self._entries.move_to_end(key)
        try:
            yield session
        finally:
            with self._lock:
                session.busy = False
                session.expires_at = time.monotonic() + self.limits.ttl_seconds

    def remember(self, key: UUID | None, session: Session, turn: Turn) -> None:
        if key is None:
            return
        with self._lock:
            if self._entries.get(key) is not session:
                raise ConversationError(409, "session_reset", "This conversation was reset.")
            if turn.source_ids and session.scope is None:
                return
            session.turns.append(turn)
            del session.turns[:-self.limits.turns]
            while sum(previous.estimated_tokens for previous in session.turns) > self.limits.tokens:
                session.turns.pop(0)

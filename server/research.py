import logging
from typing import Any

from pydantic import BaseModel

from server.browser_context import redact_text, sanitize_url
from server.conversation import ConversationError, ResearchResult, ResearchSource


logger = logging.getLogger(__name__)


class FirecrawlSource(BaseModel):
    title: str
    url: str
    excerpt: str


class FirecrawlResearch(BaseModel):
    sources: list[FirecrawlSource]


def _sources(rows: list[Any]) -> list[ResearchSource]:
    sources = []
    seen = set()
    for row in rows:
        if isinstance(row, BaseModel):
            row = row.model_dump()
        if not isinstance(row, dict) or not isinstance(row.get("url"), str):
            continue
        url = sanitize_url(row["url"][:2048])
        excerpt = row.get("excerpt") or row.get("content") or row.get("description")
        if not url or url in seen or not isinstance(excerpt, str) or not excerpt.strip():
            continue
        seen.add(url)
        title = row.get("title")
        sources.append(ResearchSource(
            id=f"research-{len(sources) + 1}",
            title=redact_text(title[:300]) if isinstance(title, str) else url,
            url=url,
            excerpt=redact_text(excerpt[:1800]).strip()[:900],
        ))
        if len(sources) == 3:
            break
    if rows and not sources:
        raise ValueError("Invalid research results")
    return sources


def search_public_web(query: str, tavily, firecrawl=None) -> ResearchResult:
    query = redact_text(query[:4000])
    if firecrawl is not None:
        try:
            if hasattr(firecrawl, "agent"):
                result = firecrawl.agent(
                    prompt=query, schema=FirecrawlResearch.model_json_schema(), timeout=45, max_credits=10,
                    model="spark-2",
                )
                if getattr(result, "status", None) != "completed":
                    raise ValueError("Firecrawl did not complete")
                rows = FirecrawlResearch.model_validate(result.data).sources
            else:
                rows = firecrawl.search(query, limit=3, timeout=30000).web
            return ResearchResult(provider="firecrawl", sources=_sources(rows or []))
        except Exception as error:
            logger.warning("Firecrawl failed (%s); falling back to Tavily.", type(error).__name__)
    try:
        result = tavily.search(query, search_depth="basic", max_results=3, timeout=20)
        if not isinstance(result, dict) or result.get("error") or not isinstance(result.get("results"), list):
            raise ValueError("Invalid Tavily results")
        return ResearchResult(provider="tavily", sources=_sources(result["results"]))
    except Exception as error:
        status = getattr(error, "status_code", None)
        if status == 429 or type(error).__name__ in {"RateLimitError", "UsageLimitExceededError"}:
            raise ConversationError(429, "research_quota", "Web research reached its provider limit.") from None
        logger.warning("Tavily failed (%s).", type(error).__name__)
        raise ConversationError(502, "research_failed", "The web research provider is unavailable. Try again.") from None

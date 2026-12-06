import re
from collections.abc import Callable
from dataclasses import dataclass

from pydantic import BaseModel, ConfigDict

from server.browser_context import Source
from server.conversation import Intent, Turn


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    intent: Intent


@dataclass(frozen=True)
class Route:
    intent: Intent
    sources: list[Source]
    web: bool = False
    reuse_research: bool = False
    clarification: str = ""


SOURCE_ID = re.compile(r"\b(?:source|legacy)-\d+\b", re.I)
EXCLUDED_SOURCE = re.compile(r"\b(?:ignore|omit|exclude|except|without|not)\s+((?:source|legacy)-\d+)\b", re.I)
GREETING = re.compile(r"(?:hello|hi|hey|good (?:morning|afternoon|evening))[!.? ]*", re.I)
FOLLOW_UP = re.compile(
    r"\b(?:explain|say|show|summarize|clarify|expand on|turn|make|convert)\s+(?:that|it|those|this)\b"
    r"|\b(?:from|based on|using)\s+(?:that|it|those)\b"
    r"|\b(?:again|earlier answer|previous reply|what about that)\b"
    r"|^\s*(?:why|how so|(?:can you )?elaborate)[?.! ]*$", re.I,
)
DASHBOARD = re.compile(
    r"(?:^|[.!?;]\s+|\b(?:and|then)\s+)"
    r"(?:\s*(?:please|can you|could you|would you|i want you to)\s+)*\s*"
    r"(?:create|build|make|generate|design|turn|convert|visualize)\b[^.!?;]{0,100}\bdashboard\b"
    r"|^\s*i\s+(?:want|need|would like)\s+(?:a|an|the)\s+[^.!?;]{0,40}\bdashboard\b"
    r"|^\s*(?:(?:a|the)\s+)?dashboard\s+(?:for|of|about|from)\b", re.I,
)
ANALYSIS = re.compile(
    r"\b(?:this|these|both|all|selected|current|open|my)\s+(?:browser\s+)?(?:tabs?|pages?|sources?)\b"
    r"|\b(?:compare|summari[sz]e|analy[sz]e)\s+(?:them|both|the selected|the sources)\b"
    r"|^\s*what should i explore next[?.! ]*$", re.I,
)
NO_WEB = re.compile(
    r"\b(?:do not|don't|without|never|avoid|no|rather than|instead of)\s+"
    r"(?:need to\s+)?(?:using\s+)?(?:any\s+)?(?:external\s+)?"
    r"(?:web(?:\s+search)?|internet|online|browsing|research|search(?:ing)?|look(?:ing)? up)\b"
    r"|\b(?:only|just)\s+(?:use\s+)?(?:these|selected|provided|browser|my)\s+(?:tabs?|pages?|sources?)\b",
    re.I,
)
WEB_REQUEST = re.compile(
    r"(?:^|[.!?;]\s+)(?:\s*(?:yes[,]?|please|can you|could you|would you)\s+)*\s*"
    r"(?:research(?!\s+(?:is|are|methods?|papers?)(?:\s|$))|look up|"
    r"(?:search|browse)\s+(?:the web|the internet|online|for)|find\b[^.!?;]{0,65}\b(?:online|on the web))\b"
    r"|\b(?:and|then)\s+(?:look up|(?:search|browse)\s+(?:the web|online|for)|"
    r"research\s+[^.!?;]{0,65}\b(?:online|on the web))\b",
    re.I,
)
REUSE_RESEARCH = re.compile(
    r"\b(?:use|using|from|based on|about|summarize|explain)\b[^.!?;]{0,50}"
    r"\b(?:the research|the findings|the search results|(?:previous|earlier|last|prior|saved|that|those|these)\s+"
    r"(?:research|findings|search results))\b", re.I,
)
ALL_SOURCES = re.compile(r"\b(?:all (?:the |selected )?sources|(?:and|with) (?:all )?the others)\b", re.I)


def route_request(
    message: str, requested: Intent | None, sources: list[Source], history: list[Turn],
    classify: Callable[[str, int, Intent | None], Decision],
) -> Route:
    chosen = {source.id.lower(): source for source in sources}
    excluded = {match.lower() for match in EXCLUDED_SOURCE.findall(message)}
    referenced = {match.lower() for match in SOURCE_ID.findall(message)} - excluded
    if missing := referenced.difference(chosen):
        return Route("clarification", [], clarification=(
            f"{', '.join(sorted(missing))} is unavailable. Select and preview the requested source before sending."
        ))
    if re.search(r"\bboth (?:selected )?sources\b", message, re.I) and len(sources) != 2:
        return Route("clarification", [], clarification="Select two sources, or name the two source IDs to compare.")
    target = sources if not referenced or ALL_SOURCES.search(message) else [
        source for source in sources if source.id.lower() in referenced
    ]
    target = [source for source in target if source.id.lower() not in excluded]
    last = history[-1] if history else None
    follow_up = bool(FOLLOW_UP.search(message) and not referenced and not ALL_SOURCES.search(message))
    dashboard = bool(DASHBOARD.search(message))
    explicit_context = bool(referenced or excluded or (sources and ANALYSIS.search(message)))
    # Quoted examples do not grant permission to send a query to an external provider.
    unquoted = re.sub(r'`[^`]*`|"[^"]*"|“[^”]*”', "", message)
    web = not NO_WEB.search(unquoted) and (
        requested == "research" or bool(WEB_REQUEST.search(unquoted) and (
            not explicit_context or re.search(r"\b(?:online|the web|the internet)\b", unquoted, re.I)
        ))
    )
    if requested:
        intent = requested
    elif GREETING.fullmatch(message):
        return Route("chat", [])
    elif dashboard:
        intent = "dashboard"
    elif web:
        intent = "research"
    elif explicit_context:
        intent = "analysis"
    elif follow_up:
        if last is None:
            return Route("clarification", [], clarification="What would you like me to explain or revisit?")
        intent = "analysis" if last.source_ids else "chat"
    elif REUSE_RESEARCH.search(message) and any(turn.research for turn in history):
        intent = "chat"
    else:
        try:
            intent = classify(message, len(sources), last.intent if last else None).intent
        except Exception:
            return Route("clarification", [], clarification=(
                "I couldn't determine what you want to do. Choose a mode or say whether you want an answer, web research, or a dashboard."
            ))

    if intent == "research" and not web:
        return Route("clarification", [], clarification="Should I search the web, or answer using your selected sources?")
    if intent == "research" and (GREETING.fullmatch(message) or re.fullmatch(
        r"(?:please\s+)?(?:research|search|browse|look up)(?:\s+(?:on )?the web|\s+online|\s+this topic)?[.!?: ]*",
        message, re.I,
    )):
        return Route("clarification", [], clarification="What topic should I research on the web?")
    if intent == "clarification":
        return Route("clarification", [], clarification="What would you like me to answer, research, or build?")
    if follow_up and last and not referenced and not explicit_context:
        target = [source for source in target if source.id in last.source_ids]
    if intent == "analysis" and not target:
        return Route("clarification", [], clarification="Select and preview the sources you'd like me to analyze.")

    reuse = bool(REUSE_RESEARCH.search(message) or (follow_up and last and last.research))
    return Route(intent, [] if intent == "research" else target,
                 web=bool(web and intent in {"research", "dashboard"}), reuse_research=reuse)

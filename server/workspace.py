import html
import json
import re
from collections.abc import Mapping
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from server.browser_context import redact_text, sanitize_url


MAX_WORKSPACE_BYTES = 96_000
MAX_COMPONENTS = 16
MAX_DEPTH = 12


def plain_text(value: str) -> str:
    decoded = html.unescape(html.unescape(value))
    if re.search(r"<\s*[/!?]?[a-z][^>]*>|<\s*!--|(?:java|vb)script\s*:|data\s*:\s*text/html", decoded, re.I):
        raise ValueError("Workspace text cannot contain executable content or markup.")
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]", decoded):
        raise ValueError("Workspace text contains a control character.")
    return value


Title = Annotated[str, Field(min_length=1, max_length=120), AfterValidator(plain_text)]
Text = Annotated[str, Field(max_length=1600), AfterValidator(plain_text)]
Cell = Annotated[str, Field(max_length=240), AfterValidator(plain_text)]
Identifier = Annotated[str, Field(pattern=r"^[a-z][a-z0-9-]{0,47}$")]
SourceId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,80}$")]
SourceIds = Annotated[list[SourceId], Field(max_length=50)]


class Schema(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class HeadingProps(Schema):
    text: Title
    level: Literal[2, 3]


class TextProps(Schema):
    text: Text


class MetricProps(Schema):
    label: Title
    value: Cell
    detail: Text


class TableProps(Schema):
    title: Title
    columns: list[Title] = Field(min_length=1, max_length=8)
    rows: list[Annotated[list[Cell], Field(max_length=8)]] = Field(max_length=35)
    interactions: list[Literal["filter", "sort"]] = Field(max_length=2)

    @model_validator(mode="after")
    def aligned_rows(self):
        if any(len(row) != len(self.columns) for row in self.rows):
            raise ValueError("Table rows must match the column count.")
        if len(set(self.interactions)) != len(self.interactions):
            raise ValueError("Table interactions must be unique.")
        return self


class Point(Schema):
    label: Title
    value: float = Field(ge=-1e12, le=1e12, allow_inf_nan=False)


class ChartProps(Schema):
    title: Title
    points: list[Point] = Field(min_length=1, max_length=24)


class ChecklistItem(Schema):
    id: Identifier
    label: Title
    checked: bool


class ChecklistProps(Schema):
    title: Title
    items: list[ChecklistItem] = Field(min_length=1, max_length=24)
    interaction: Literal["toggle"]

    @model_validator(mode="after")
    def unique_ids(self):
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError("Checklist item IDs must be unique.")
        return self


class TimelineItem(Schema):
    date_label: Cell
    title: Title
    text: Text


class TimelineProps(Schema):
    title: Title
    items: list[TimelineItem] = Field(min_length=1, max_length=20)


class AccordionItem(Schema):
    title: Title
    text: Text


class AccordionProps(Schema):
    title: Title
    items: list[AccordionItem] = Field(min_length=1, max_length=16)
    interaction: Literal["expand"]


class SourcesProps(Schema):
    title: Title


class Component(Schema):
    id: Identifier
    span: Literal["full", "half"]
    source_ids: SourceIds


class Heading(Component):
    type: Literal["heading"]
    props: HeadingProps


class TextBlock(Component):
    type: Literal["text"]
    props: TextProps


class Metric(Component):
    type: Literal["metric"]
    props: MetricProps


class Table(Component):
    type: Literal["table", "comparison_table"]
    props: TableProps


class Chart(Component):
    type: Literal["bar_chart", "line_chart", "pie_chart"]
    props: ChartProps

    @model_validator(mode="after")
    def valid_chart(self):
        if self.type == "pie_chart":
            values = [point.value for point in self.props.points]
            if min(values) < 0 or sum(values) <= 0:
                raise ValueError("Pie charts require nonnegative values and a positive total.")
        return self


class Checklist(Component):
    type: Literal["checklist"]
    props: ChecklistProps


class Timeline(Component):
    type: Literal["timeline"]
    props: TimelineProps


class Accordion(Component):
    type: Literal["accordion"]
    props: AccordionProps


class Sources(Component):
    type: Literal["sources"]
    props: SourcesProps


WorkspaceComponent = Annotated[
    Heading | TextBlock | Metric | Table | Chart | Checklist | Timeline | Accordion | Sources,
    Field(discriminator="type"),
]


class WorkspaceDraft(Schema):
    schema_version: Literal[1]
    title: Title
    description: Text
    source_ids: SourceIds
    components: list[WorkspaceComponent] = Field(min_length=1, max_length=MAX_COMPONENTS)

    @model_validator(mode="after")
    def unique_ids_and_declared_sources(self):
        if len({component.id for component in self.components}) != len(self.components):
            raise ValueError("Component IDs must be unique.")
        declared = set(self.source_ids)
        if len(declared) != len(self.source_ids):
            raise ValueError("Workspace source IDs must be unique.")
        for component in self.components:
            referenced = set(component.source_ids)
            if len(referenced) != len(component.source_ids) or not referenced.issubset(declared):
                raise ValueError("Component source IDs must be unique and declared by the workspace.")
            if component.type == "sources" and not referenced:
                raise ValueError("A source component requires source IDs.")
        return self


class WorkspaceReference(Schema):
    id: SourceId
    title: str = Field(max_length=300)
    url: str | None

    @field_validator("url")
    @classmethod
    def public_link(cls, value: str | None) -> str | None:
        return reference_url(value) if value else None


class Workspace(WorkspaceDraft):
    references: list[WorkspaceReference] = Field(max_length=50)

    @model_validator(mode="after")
    def resolved_references_match(self):
        if [reference.id for reference in self.references] != self.source_ids:
            raise ValueError("Workspace references must match its declared source IDs.")
        return self


def reference_url(value: str) -> str | None:
    url = sanitize_url(value)
    host = urlsplit(url).hostname
    # Local names and literal IP addresses are displayed without a clickable link.
    if not host or not re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+", host, re.I):
        return None
    if host.endswith((".local", ".localhost", ".internal", ".lan", ".test", ".invalid", ".arpa")):
        return None
    return url if len(url) <= 2048 else None


def _unique_object(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate JSON keys.")
    return fields


def parse_workspace(output: str, allowed: Mapping[str, tuple[str, str]]) -> Workspace:
    if not isinstance(output, str) or len(output.encode("utf-8")) > MAX_WORKSPACE_BYTES:
        raise ValueError("Workspace output exceeds its size limit.")
    value = json.loads(output, object_pairs_hook=_unique_object)
    pending = [(value, 1)]
    while pending:
        node, depth = pending.pop()
        if depth > MAX_DEPTH:
            raise ValueError("Workspace output exceeds its nesting limit.")
        if isinstance(node, (dict, list)):
            pending.extend((child, depth + 1) for child in (node.values() if isinstance(node, dict) else node))
    draft = WorkspaceDraft.model_validate(value)
    if not set(draft.source_ids).issubset(allowed):
        raise ValueError("Workspace references an unauthorized source.")
    references = [
        WorkspaceReference(id=key, title=redact_text(allowed[key][0])[:300], url=allowed[key][1])
        for key in draft.source_ids
    ]
    document = Workspace(**draft.model_dump(), references=references)
    if len(document.model_dump_json().encode("utf-8")) > MAX_WORKSPACE_BYTES:
        raise ValueError("Resolved workspace exceeds its size limit.")
    return document


def provider_schema(value: dict) -> dict:
    """Project Pydantic's schema onto the providers' common JSON Schema vocabulary."""
    result = {}
    for key in ("type", "required", "enum", "$ref", "additionalProperties"):
        if key in value:
            result[key] = value[key]
    if "const" in value:
        result["enum"] = [value["const"]]
    if not result.get("type") and "const" in value:
        result["type"] = "integer" if isinstance(value["const"], int) else "string"
    for key in ("properties", "$defs"):
        if key in value:
            result[key] = {name: provider_schema(child) for name, child in value[key].items()}
    if "items" in value:
        result["items"] = provider_schema(value["items"])
    if choices := value.get("oneOf") or value.get("anyOf"):
        result["anyOf"] = [provider_schema(child) for child in choices]
    return result


WORKSPACE_SCHEMA = provider_schema(WorkspaceDraft.model_json_schema())

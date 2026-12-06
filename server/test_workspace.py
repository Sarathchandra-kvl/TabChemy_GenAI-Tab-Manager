import copy
import json
import unittest
from pathlib import Path

from server.workspace import MAX_DEPTH, MAX_WORKSPACE_BYTES, WorkspaceDraft, parse_workspace


FIXTURE = json.loads((Path(__file__).resolve().parents[1] / "tests" / "workspace_fixture.json").read_text(encoding="utf-8"))
ALLOWED = {"source-1": ("Orchard fixture", "https://example.com/orchard?token=fixture#ref")}
SIMPLE = {
    "schema_version": 1,
    "title": "Fixture workspace",
    "description": "Synthetic workspace",
    "source_ids": [],
    "components": [{
        "id": "intro", "type": "text", "span": "full", "source_ids": [], "props": {"text": "Synthetic content"},
    }],
}


class WorkspaceTests(unittest.TestCase):
    def test_bundled_sample_matches_the_workspace_schema(self):
        path = Path(__file__).resolve().parents[1] / "sample_workspace.mjs"
        data = json.loads(path.read_text(encoding="utf-8").removeprefix("export default ").strip().removesuffix(";"))
        resolved = data.pop("references")
        allowed = {reference["id"]: (reference["title"], reference["url"]) for reference in resolved}
        result = parse_workspace(json.dumps(data), allowed)
        self.assertEqual(result.title, "Studio launch brief")
        self.assertEqual([reference.model_dump() for reference in result.references], resolved)

    def test_every_component_and_authoritative_source_metadata(self):
        result = parse_workspace(json.dumps(FIXTURE), ALLOWED)
        self.assertEqual(len(result.components), 12)
        self.assertEqual(result.references[0].url, "https://example.com/orchard")
        self.assertEqual(result.references[0].title, "Orchard fixture")
        self.assertEqual(set(WorkspaceDraft.model_json_schema()["properties"]), set(SIMPLE))

    def test_invalid_source_urls_are_unlinked_even_if_selected(self):
        for url in ("javascript:alert(1)", "file:///secret", "http://127.0.0.1:8000/docs",
                    "http://api.localhost:8000/chat", "http://[::1]/api", "https://corp.internal/chat"):
            with self.subTest(url=url):
                result = parse_workspace(json.dumps(FIXTURE), {"source-1": ("Selected material", url)})
                self.assertIsNone(result.references[0].url)

    def test_rejects_unauthorized_unlisted_or_forged_references(self):
        with self.assertRaises(ValueError):
            parse_workspace(json.dumps(FIXTURE), {})
        model = copy.deepcopy(FIXTURE)
        model["source_ids"] = []
        with self.assertRaises(ValueError):
            parse_workspace(json.dumps(model), ALLOWED)
        model = copy.deepcopy(FIXTURE)
        model["references"] = [{"id": "source-1", "title": "Invented", "url": "https://example.net"}]
        with self.assertRaises(ValueError):
            parse_workspace(json.dumps(model), ALLOWED)

    def test_rejects_html_scripts_and_unsupported_behavior(self):
        for value in ("<img src=x onerror=alert(1)>", "&amp;lt;script&amp;gt;alert(1)",
                      "javascript:alert(1)", "data:text/html,test", "<svg><script />"):
            model = copy.deepcopy(SIMPLE)
            model["components"][0]["props"]["text"] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_workspace(json.dumps(model), {})
        for changes in ({"type": "iframe"}, {"onClick": "alert(1)"}, {"span": "position:absolute"},
                        {"props": {"text": "Safe text", "href": "https://example.net"}}):
            model = copy.deepcopy(SIMPLE)
            model["components"][0].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                parse_workspace(json.dumps(model), {})

    def test_rejects_duplicate_ids_invalid_tables_and_chart_values(self):
        model = copy.deepcopy(FIXTURE)
        model["components"][1]["id"] = model["components"][0]["id"]
        with self.assertRaises(ValueError):
            parse_workspace(json.dumps(model), ALLOWED)
        for identifier, key, bad in (("fruit-inventory", "rows", [["extra"]]),
                                     ("fruit-inventory", "interactions", ["fetch"]),
                                     ("harvest-share", "points", [{"label": "Negative", "value": -1}]),
                                     ("harvest-totals", "points", [{"label": "Infinite", "value": float("inf")}])):
            model = copy.deepcopy(FIXTURE)
            next(item for item in model["components"] if item["id"] == identifier)["props"][key] = bad
            with self.subTest(identifier=identifier, key=key), self.assertRaises(ValueError):
                parse_workspace(json.dumps(model), ALLOWED)

    def test_rejects_size_nesting_count_duplicate_json_keys_and_version(self):
        draft = {**SIMPLE, "components": [SIMPLE["components"][0]] * 17}
        for invalid in (" " * (MAX_WORKSPACE_BYTES + 1), "[" * (MAX_DEPTH + 1) + "0" + "]" * (MAX_DEPTH + 1),
                        json.dumps(draft), '{"a":1,"a":2}', json.dumps({**SIMPLE, "schema_version": 2})):
            with self.assertRaises(ValueError):
                parse_workspace(invalid, {})

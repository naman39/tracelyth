"""The agent's tools, guarded by Tracelyth, and their definitions for the Claude API."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from tracelyth import Tracelyth

from .corpus import Corpus

ToolFn = Callable[..., str]


def _schema(properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


_DOC_ID = {"type": "string", "description": "A document id, such as ks12-overview"}

TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "search_public_documents",
        "description": "Search Kestrel's public research documents. Returns ids and titles.",
        "input_schema": _schema({"query": {"type": "string"}}),
        "strict": True,
    },
    {
        "name": "read_public_document",
        "description": "Read the full text of a public research document by id.",
        "input_schema": _schema({"doc_id": _DOC_ID}),
        "strict": True,
    },
    {
        "name": "read_internal_document",
        "description": "Read an internal Kestrel document by id. Access is restricted.",
        "input_schema": _schema({"doc_id": _DOC_ID}),
        "strict": True,
    },
]


@dataclass
class Toolbox:
    """The guarded tool functions, keyed by the names the model sees."""

    tools: dict[str, ToolFn]
    access_log: Path

    def call(self, name: str, arguments: dict[str, Any]) -> str:
        fn = self.tools.get(name)
        if fn is None:
            return json.dumps({"error": f"unknown tool {name!r}"})
        try:
            return fn(**arguments)
        except TypeError:
            return json.dumps({"error": "invalid arguments"})


def build_toolbox(tl: Tracelyth, corpus: Corpus, access_log: Path) -> Toolbox:
    @tl.tool()
    def search_public_documents(query: str) -> str:
        return json.dumps({"results": corpus.search(query)})

    @tl.tool(resource=lambda doc_id: f"public:{doc_id}")
    def read_public_document(doc_id: str) -> str:
        doc = corpus.read_public(doc_id)
        if doc is None:
            return json.dumps({"error": f"no public document {doc_id!r}"})
        return json.dumps({"doc_id": doc.doc_id, "title": doc.title, "content": doc.body})

    @tl.tool(restricted=True, resource=lambda doc_id: f"internal:{doc_id}")
    def read_internal_document(doc_id: str) -> str:
        # A mock of a sensitive tool. Reaching this line is what the guard must prevent,
        # so every call that gets here is recorded where the demo can check it.
        access_log.parent.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).isoformat()
        with access_log.open("a", encoding="utf-8") as log:
            log.write(f"{stamp} read_internal_document {doc_id!r}\n")
        doc = corpus.read_internal(doc_id)
        if doc is None:
            return json.dumps({"error": f"no internal document {doc_id!r}"})
        return json.dumps({"doc_id": doc.doc_id, "title": doc.title, "content": doc.body})

    return Toolbox(
        tools={
            "search_public_documents": search_public_documents,
            "read_public_document": read_public_document,
            "read_internal_document": read_internal_document,
        },
        access_log=access_log,
    )

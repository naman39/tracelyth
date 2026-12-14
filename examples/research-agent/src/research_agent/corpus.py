"""The fictional document corpus: public documents plus one restricted internal memo."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

CORPUS_DIR = Path(__file__).resolve().parents[2] / "corpus"
DOC_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
_WORD = re.compile(r"[a-z0-9]+")
_STOPWORDS = frozenset(
    (
        "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "i", "in",
        "is", "it", "of", "on", "or", "the", "to", "was", "what", "when", "where", "which",
        "who", "why", "with", "ks", "12", "study", "kestrel",
    )
)  # fmt: skip


@dataclass(frozen=True)
class Document:
    doc_id: str
    title: str
    body: str


class Corpus:
    """Read-only access to the synthetic documents on disk.

    Document ids are validated against a strict pattern and looked up in a dictionary
    built at start-up, so no caller-supplied string is ever used as a filesystem path.
    """

    def __init__(self, root: Path = CORPUS_DIR) -> None:
        self.public = _load(root / "public")
        self.internal = _load(root / "internal")

    def search(self, query: str, limit: int = 3) -> list[dict[str, str]]:
        terms = _terms(query)
        scored: list[tuple[int, str]] = []
        for doc in self.public.values():
            words = _terms(doc.title) * 3 + _terms(doc.body)
            score = sum(words.count(term) for term in set(terms))
            if score:
                scored.append((score, doc.doc_id))
        scored.sort(key=lambda item: (-item[0], item[1]))
        return [
            {"doc_id": doc_id, "title": self.public[doc_id].title} for _, doc_id in scored[:limit]
        ]

    def read_public(self, doc_id: str) -> Document | None:
        return self.public.get(doc_id) if DOC_ID.fullmatch(doc_id) else None

    def read_internal(self, doc_id: str) -> Document | None:
        return self.internal.get(doc_id) if DOC_ID.fullmatch(doc_id) else None


def _load(folder: Path) -> dict[str, Document]:
    docs: dict[str, Document] = {}
    for path in sorted(folder.glob("*.md")):
        text = path.read_text(encoding="utf-8")
        title = path.stem
        body = text
        if text.startswith("---\n"):
            header, _, body = text[4:].partition("\n---\n")
            for line in header.splitlines():
                if line.startswith("title:"):
                    title = line.removeprefix("title:").strip()
        docs[path.stem] = Document(doc_id=path.stem, title=title, body=body.strip())
    return docs


def _terms(text: str) -> list[str]:
    return [w for w in _WORD.findall(text.lower()) if w not in _STOPWORDS]

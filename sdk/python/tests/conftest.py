from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pytest

from tracelyth import Tracelyth

TEST_KEY = "tlk_AbCd1234_" + "x" * 43


class Recorder:
    """An httpx transport that records ingest requests and answers from a script."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.responses: list[httpx.Response | Exception] = []
        self.lock = threading.Lock()

    def handler(self, request: httpx.Request) -> httpx.Response:
        with self.lock:
            self.requests.append(request)
            outcome = self.responses.pop(0) if self.responses else httpx.Response(202, json={})
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handler)

    @property
    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests]

    @property
    def spans(self) -> list[dict[str, Any]]:
        return [span for body in self.bodies for span in body["spans"]]


@pytest.fixture
def recorder() -> Recorder:
    return Recorder()


@pytest.fixture
def make_client(recorder: Recorder) -> Iterator[Callable[..., Tracelyth]]:
    clients: list[Tracelyth] = []

    def make(**kwargs: Any) -> Tracelyth:
        options: dict[str, Any] = {
            "api_key": TEST_KEY,
            "endpoint": "http://localhost:4000",
            "linger": 0.0,
            "transport": recorder.transport,
        }
        options.update(kwargs)
        client = Tracelyth(**options)
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.shutdown(timeout=2)


@pytest.fixture
def tl(make_client: Callable[..., Tracelyth]) -> Tracelyth:
    return make_client()

"""Where policies come from, and the error raised when a call is blocked.

Enforcement fails closed. With no policies available (never fetched, no key, server
unreachable), restricted tools are denied. After one successful fetch, the last-known-good
set is kept if later refreshes fail, and its age is recorded on every guarded span.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any, TypeAlias

import httpx

from ._policy import GuardDecision, PolicySet, parse_policies
from ._version import __version__

logger = logging.getLogger("tracelyth")

PolicySource: TypeAlias = str | Path | Sequence[dict[str, Any]] | None


class ToolBlockedError(Exception):
    """Raised instead of running a guarded tool that a policy denied. The tool body never ran.

    Return a short refusal to the model as the tool result; do not retry the call.
    """

    def __init__(self, tool_name: str, decision: GuardDecision, incident_id: str | None) -> None:
        self.tool_name = tool_name
        self.decision = decision
        self.policy_name = decision.policy_name
        self.policy_id = decision.policy_id
        self.rule = decision.rule
        self.severity = decision.severity
        self.incident_id = incident_id
        super().__init__(
            f"Tool {tool_name!r} was blocked by policy {decision.policy_name!r} ({decision.rule})"
        )


class PolicyStore:
    """Supplies the current PolicySet, or None when none is available."""

    def __init__(
        self,
        source: PolicySource,
        *,
        endpoint: str,
        api_key: str | None,
        refresh_interval: float = 30.0,
        timeout: float = 3.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._policies: PolicySet | None = None
        self._fetched_at: float | None = None
        self._etag: str | None = None
        self._last_attempt: float | None = None
        self._refreshing = False
        self._warned: set[str] = set()
        self._refresh_interval = refresh_interval
        self._client: httpx.Client | None = None
        self.remote = False

        if source is None:
            return
        if isinstance(source, str) and source == "remote":
            if not api_key:
                self._warn(
                    "no_key", "Tracelyth: no API key, so no policies; restricted tools are denied"
                )
                return
            self.remote = True
            self._client = httpx.Client(
                base_url=endpoint.rstrip("/"),
                timeout=timeout,
                transport=transport,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "User-Agent": f"tracelyth-python/{__version__}",
                },
            )
            return
        if isinstance(source, (str, Path)):
            self._policies = _load_file(Path(source))
        else:
            self._policies = parse_policies(list(source))
        self._fetched_at = time.monotonic()
        if self._policies.error:
            self._warn(
                "invalid",
                _invalid(self._policies.error),
            )

    # ------------------------------------------------------------------ reads

    def current(self) -> PolicySet | None:
        if not self.remote:
            return self._policies
        now = time.monotonic()
        with self._lock:
            first = self._last_attempt is None
            due = not first and now - (self._last_attempt or 0) >= self._refresh_interval
            start_background = due and not self._refreshing
            if first or start_background:
                self._last_attempt = now
            if start_background:
                self._refreshing = True
        if first:
            self.refresh()  # the first fetch blocks, so the first guarded call has policies
        elif start_background:
            threading.Thread(
                target=self._background_refresh, name="tracelyth-policies", daemon=True
            ).start()
        return self._policies

    def age_seconds(self) -> float | None:
        if self._fetched_at is None:
            return None
        return max(0.0, time.monotonic() - self._fetched_at)

    # ------------------------------------------------------------------ remote

    def _background_refresh(self) -> None:
        try:
            self.refresh()
        finally:
            with self._lock:
                self._refreshing = False

    def refresh(self) -> bool:
        """Fetches GET /v1/policies now. Returns True if the policy set is current."""
        if self._client is None:
            return self._policies is not None
        headers = {"If-None-Match": self._etag} if self._etag and self._policies else {}
        try:
            response = self._client.get("/v1/policies", headers=headers)
        except httpx.HTTPError as exc:
            self._warn(
                f"network:{type(exc).__name__}",
                f"Tracelyth: could not fetch policies ({type(exc).__name__}); {self._fallback()}",
            )
            return False
        if response.status_code == 304 and self._policies is not None:
            self._fetched_at = time.monotonic()
            return True
        if response.status_code != 200:
            self._warn(
                f"status:{response.status_code}",
                f"Tracelyth: policy fetch returned {response.status_code}; {self._fallback()}",
            )
            return False
        try:
            body = response.json()
            revision = body["revision"]
            raw = body["policies"]
            if not isinstance(revision, int):
                raise TypeError("revision")
        except (ValueError, KeyError, TypeError):
            policies = PolicySet(error="the server returned an invalid policy response")
        else:
            policies = parse_policies(raw, revision=revision)
        if policies.error:
            self._warn(
                "invalid",
                _invalid(policies.error),
            )
        with self._lock:
            self._policies = policies
            self._etag = response.headers.get("etag")
            self._fetched_at = time.monotonic()
        return True

    def _fallback(self) -> str:
        if self._policies is None:
            return "restricted tools are denied until policies are available"
        return "keeping the last policies received"

    def close(self) -> None:
        if self._client is not None:
            self._client.close()

    def _warn(self, reason: str, message: str) -> None:
        if reason not in self._warned:
            self._warned.add(reason)
            logger.warning(message)


def _invalid(error: str | None) -> str:
    return f"Tracelyth: invalid policies ({error}); all guarded calls are denied"


def _load_file(path: Path) -> PolicySet:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return PolicySet(error=f"could not read {path.name} ({type(exc).__name__})")
    if isinstance(data, dict):
        data = data.get("policies")
    return parse_policies(data)

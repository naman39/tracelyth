"""The public client: configuration, span scopes, decorators and lifecycle."""

from __future__ import annotations

import atexit
import contextlib
import contextvars
import functools
import inspect
import logging
import os
import uuid
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from re import Pattern
from types import TracebackType
from typing import Any, TypeVar, cast, overload
from urllib.parse import urlsplit

import httpx

from ._exporter import EventKind, Exporter
from ._guard import PolicySource, PolicyStore, ToolBlockedError
from ._policy import BUILTIN_EVALUATION_ERROR, GuardDecision, evaluate
from ._redact import CAPTURE_MODES, Capture, CaptureMode, Redactor
from ._span import Span, SpanKind, _current_span, current_span

logger = logging.getLogger("tracelyth")

F = TypeVar("F", bound=Callable[..., Any])
T = TypeVar("T")

DEFAULT_ENDPOINT = "http://localhost:4000"
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_TRUTHY = {"1", "true", "yes", "on"}


class Tracelyth:
    """Records what an AI agent does and sends it to a Tracelyth server.

    Telemetry fails open: if the server is unreachable, spans are retried and then dropped,
    and the agent keeps running. Nothing in this class raises into agent code except for
    configuration mistakes made at construction time.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        endpoint: str | None = None,
        capture: CaptureMode = "redacted",
        environment: str | None = None,
        redact_patterns: Iterable[str | Pattern[str]] = (),
        disabled: bool | None = None,
        allow_insecure: bool = False,
        max_queue_size: int = 2048,
        linger: float = 0.5,
        max_retries: int = 3,
        timeout: float = 5.0,
        transport: httpx.BaseTransport | None = None,
        policies: PolicySource = "remote",
        policy_refresh_interval: float = 30.0,
    ) -> None:
        if capture not in CAPTURE_MODES:
            raise ValueError(f"capture must be one of {CAPTURE_MODES}, got {capture!r}")
        self.capture = Capture(capture, Redactor(redact_patterns))
        self.environment = environment
        self.endpoint = (
            endpoint or os.environ.get("TRACELYTH_ENDPOINT") or DEFAULT_ENDPOINT
        ).rstrip("/")
        _check_endpoint(self.endpoint, allow_insecure)

        if disabled is None:
            disabled = os.environ.get("TRACELYTH_DISABLED", "").strip().lower() in _TRUTHY
        key = api_key if api_key is not None else os.environ.get("TRACELYTH_API_KEY")

        self._exporter: Exporter | None = None
        if disabled:
            pass
        elif not key:
            logger.warning(
                "Tracelyth: no API key (set TRACELYTH_API_KEY); spans will not be exported"
            )
        else:
            self._exporter = Exporter(
                endpoint=self.endpoint,
                api_key=key,
                max_queue_size=max_queue_size,
                linger=linger,
                max_retries=max_retries,
                timeout=timeout,
                transport=transport,
            )
            atexit.register(self.shutdown)

        # Enforcement does not depend on telemetry: TRACELYTH_DISABLED leaves the guard on.
        self._policies = PolicyStore(
            policies,
            endpoint=self.endpoint,
            api_key=key,
            refresh_interval=policy_refresh_interval,
            transport=transport,
        )

    # ---------------------------------------------------------------- properties

    @property
    def exporting(self) -> bool:
        """True when spans are being sent to a server."""
        return self._exporter is not None

    @property
    def stats(self) -> dict[str, int]:
        """Counts of events sent and dropped so far (useful in tests and health checks)."""
        if self._exporter is None:
            return {"sent": 0, "dropped": 0}
        return {"sent": self._exporter.sent, "dropped": self._exporter.dropped}

    # ---------------------------------------------------------------- spans

    def trace(
        self,
        name: str,
        *,
        input: object = None,
        attributes: dict[str, object] | None = None,
        capture_args: bool = True,
        capture_result: bool = True,
    ) -> SpanScope:
        """An agent run. Starts a new trace, or a child agent span when one is already active.

        Use it as a context manager (`with` / `async with`) or as a decorator.
        """
        return SpanScope(self, name, "agent", input, attributes, capture_args, capture_result)

    def span(
        self,
        name: str,
        *,
        kind: SpanKind = "custom",
        input: object = None,
        attributes: dict[str, object] | None = None,
        capture_args: bool = True,
        capture_result: bool = True,
    ) -> SpanScope:
        """One step inside a trace: a model call, tool call, retrieval or custom operation."""
        return SpanScope(self, name, kind, input, attributes, capture_args, capture_result)

    def start_span(self, name: str, *, kind: SpanKind = "custom") -> Span:
        """Low-level: creates a child of the active span without activating it. Call `end()`."""
        span = Span(
            name=name,
            kind=kind,
            parent=current_span(),
            capture=self.capture,
            on_end=self._export_span,
        )
        if span.is_root and self.environment:
            span.set_attribute("tracelyth.environment", self.environment)
        return span

    def tool(
        self,
        name: str | None = None,
        *,
        restricted: bool = False,
        resource: Callable[..., object] | None = None,
        capture_args: bool = True,
        capture_result: bool = True,
    ) -> Callable[[F], F]:
        """Guards a tool function: policies are checked before every call.

        - `restricted=True`: denied unless an enforce-mode tool_access policy allows it.
        - `resource`: called with the tool's arguments; its result is normalised and checked
          against resource_access policies. If it raises or cannot be normalised, the call is
          denied.

        A denied call raises ToolBlockedError and the function body never runs. A call denied
        only by monitor-mode policies runs and is recorded as `monitored`. Either way an
        incident is reported.
        """

        def decorate(fn: F) -> F:
            tool_name = name if name is not None else getattr(fn, "__name__", None)
            if not isinstance(tool_name, str) or not 1 <= len(tool_name) <= 200:
                raise ValueError("a tool needs a name of 1 to 200 characters")
            if inspect.isgeneratorfunction(fn) or inspect.isasyncgenfunction(fn):
                raise TypeError("Tracelyth cannot guard generator functions")
            signature = _signature(fn)

            def enter(args: tuple[Any, ...], kwargs: dict[str, Any]) -> ToolCall:
                call = ToolCall(self, tool_name)
                if capture_args:
                    call.span.set_input(_bound_arguments(signature, args, kwargs))
                raw: object = None
                if resource is not None:
                    try:
                        raw = resource(*args, **kwargs)
                    except Exception:
                        raw = _UNRESOLVABLE
                call.decide(restricted=restricted, has_resource=resource is not None, raw=raw)
                return call

            if inspect.iscoroutinefunction(fn):

                @functools.wraps(fn)
                async def async_wrapper(*args: Any, **kwargs: Any) -> Any:
                    call = enter(args, kwargs)
                    try:
                        result = await fn(*args, **kwargs)
                    except BaseException as exc:
                        call.finish(exc)
                        raise
                    if capture_result:
                        call.span.set_output(result)
                    call.finish(None)
                    return result

                return cast(F, async_wrapper)

            @functools.wraps(fn)
            def wrapper(*args: Any, **kwargs: Any) -> Any:
                call = enter(args, kwargs)
                try:
                    result = fn(*args, **kwargs)
                except BaseException as exc:
                    call.finish(exc)
                    raise
                if capture_result:
                    call.span.set_output(result)
                call.finish(None)
                return result

            return cast(F, wrapper)

        return decorate

    def refresh_policies(self) -> bool:
        """Fetches policies now instead of waiting for the next refresh. True on success."""
        return self._policies.refresh()

    @staticmethod
    def current_span() -> Span | None:
        return current_span()

    @staticmethod
    def wrap_context(fn: Callable[..., T]) -> Callable[..., T]:
        """Carries the active span into a thread or executor callback.

        Example: `executor.submit(tl.wrap_context(work), item)`.
        """
        ctx = contextvars.copy_context()

        @functools.wraps(fn)
        def run(*args: Any, **kwargs: Any) -> T:
            return ctx.run(fn, *args, **kwargs)

        return run

    def instrument_anthropic(self, client: T) -> T:
        """Records every `client.messages.create` call as an `llm` span. Returns the client."""
        from .integrations.anthropic import instrument

        instrument(self, client)
        return client

    # ---------------------------------------------------------------- lifecycle

    def flush(self, timeout: float = 5.0) -> bool:
        """Blocks until queued telemetry is sent or dropped. Returns False on timeout."""
        if self._exporter is None:
            return True
        return self._exporter.flush(timeout)

    def shutdown(self, timeout: float = 5.0) -> None:
        """Flushes and stops the background worker. Called automatically at exit."""
        if self._exporter is not None:
            self._exporter.shutdown(timeout)
        self._policies.close()

    def _export_span(self, event: dict[str, Any]) -> None:
        self._submit("span", event)

    def _submit(self, kind: EventKind, event: dict[str, Any]) -> None:
        if self._exporter is not None:
            try:
                self._exporter.submit(kind, event)
            except Exception:  # fail open
                logger.debug("Tracelyth: failed to queue telemetry", exc_info=True)


_UNRESOLVABLE = object()  # a resource function raised; normalisation rejects it


class ToolCall:
    """One guarded tool call: its span, its decision and the incident it may report."""

    def __init__(self, client: Tracelyth, tool_name: str) -> None:
        self.client = client
        self.tool_name = tool_name
        self.span = client.start_span(tool_name, kind="tool")
        self.span.set_tool_name(tool_name)
        self.span.set_attribute("gen_ai.tool.name", tool_name)
        self._token: contextvars.Token[Span | None] | None = _current_span.set(self.span)

    def decide(self, *, restricted: bool, has_resource: bool, raw: object) -> None:
        store = self.client._policies
        try:
            policy_set = store.current()
            decision = evaluate(
                policy_set,
                tool=self.tool_name,
                restricted=restricted,
                has_resource=has_resource,
                resource=raw,
            )
        except Exception:  # enforcement fails closed
            logger.debug("Tracelyth: policy evaluation failed", exc_info=True)
            policy_set = None
            decision = GuardDecision(
                decision="denied",
                rule="evaluation_error",
                policy_name=BUILTIN_EVALUATION_ERROR,
                policy_version=1,
                policy_type="tool_access",
                mode="enforce",
                severity="high",
            )

        span = self.span
        span.guard = {
            "decision": decision.decision,
            "policy_id": decision.policy_id,
            "policy_name": decision.policy_name,
            "policy_version": decision.policy_version,
            "rule": decision.rule,
        }
        if restricted:
            span.set_attribute("tracelyth.guard.restricted", True)
        if policy_set is not None and policy_set.revision is not None:
            span.set_attribute("tracelyth.guard.policy_revision", policy_set.revision)
        age = store.age_seconds()
        if store.remote and age is not None:
            span.set_attribute("tracelyth.guard.policy_age_s", round(age, 1))

        incident_id = None
        if decision.decision != "allowed":
            incident_id = self._report(decision, restricted=restricted, raw=raw)
        if decision.decision == "denied":
            error = ToolBlockedError(self.tool_name, decision, incident_id)
            span.set_status("blocked")
            span.error = {"type": "ToolBlockedError", "message": str(error)[:4000]}
            self._close()
            raise error

    def _report(self, decision: GuardDecision, *, restricted: bool, raw: object) -> str:
        incident_id = str(uuid.uuid4())
        capture = self.client.capture
        resource = decision.resource if decision.resource is not None else raw
        recorded: str | None = None
        if isinstance(resource, str) and capture.mode in ("redacted", "full"):
            recorded = capture.message(resource, limit=1000)
        self.client._submit(
            "incident",
            {
                "incident_id": incident_id,
                "trace_id": self.span.trace_id,
                "span_id": self.span.span_id,
                "policy_id": decision.policy_id,
                "policy_snapshot": {
                    "name": decision.policy_name,
                    "type": decision.policy_type,
                    "version": decision.policy_version,
                    "mode": decision.mode,
                    "rule": decision.rule,
                },
                "severity": decision.severity,
                "type": decision.incident_type,
                "tool_name": self.tool_name,
                "resource": recorded,
                "outcome": "blocked" if decision.decision == "denied" else "allowed_monitor",
                "occurred_at": _now_iso(),
                "evidence": {
                    "decision": decision.decision,
                    "restricted": restricted,
                    "parent_span_id": self.span.parent_span_id,
                },
            },
        )
        return incident_id

    def finish(self, exc: BaseException | None) -> None:
        if exc is not None:
            self.span.record_exception(exc)
        self._close()

    def _close(self) -> None:
        if self._token is not None:
            with contextlib.suppress(ValueError):
                _current_span.reset(self._token)
            self._token = None
        self.span.end()


class SpanScope:
    """Returned by `Tracelyth.trace()` and `Tracelyth.span()`.

    As a context manager it creates, activates and ends one span. As a decorator it does so
    for every call of the decorated function (sync or async), capturing the arguments and
    return value according to the client's capture mode.
    """

    def __init__(
        self,
        client: Tracelyth,
        name: str,
        kind: SpanKind,
        input: object,
        attributes: dict[str, object] | None,
        capture_args: bool,
        capture_result: bool,
    ) -> None:
        self._client = client
        self._name = name
        self._kind = kind
        self._input = input
        self._attributes = attributes or {}
        self._capture_args = capture_args
        self._capture_result = capture_result
        self._span: Span | None = None
        self._token: contextvars.Token[Span | None] | None = None

    # ----------------------------------------------------- context manager

    def _open(self) -> Span:
        if self._span is not None:
            raise RuntimeError("a span scope can only be entered once; create a new one")
        span = self._client.start_span(self._name, kind=self._kind)
        for key, value in self._attributes.items():
            span.set_attribute(key, value)
        if self._input is not None:
            span.set_input(self._input)
        self._span = span
        self._token = _current_span.set(span)
        return span

    def _close(self, exc: BaseException | None) -> None:
        span = self._span
        if span is None:
            return
        if self._token is not None:
            # A scope exited in a different context than it was entered leaves the variable.
            with contextlib.suppress(ValueError):
                _current_span.reset(self._token)
            self._token = None
        if exc is not None:
            span.record_exception(exc)
        span.end()

    def __enter__(self) -> Span:
        return self._open()

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self._close(exc)

    async def __aenter__(self) -> Span:
        return self._open()

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self._close(exc)

    # ----------------------------------------------------- decorator

    def _fresh(self) -> SpanScope:
        return SpanScope(
            self._client,
            self._name,
            self._kind,
            self._input,
            self._attributes,
            self._capture_args,
            self._capture_result,
        )

    @overload
    def __call__(self, fn: F) -> F: ...

    @overload
    def __call__(self, fn: None = None) -> SpanScope: ...

    def __call__(self, fn: F | None = None) -> F | SpanScope:
        if fn is None:
            return self
        if inspect.isgeneratorfunction(fn) or inspect.isasyncgenfunction(fn):
            raise TypeError("Tracelyth cannot decorate generator functions; use a `with` block")
        signature = _signature(fn)

        def begin(args: tuple[Any, ...], kwargs: dict[str, Any]) -> tuple[SpanScope, Span]:
            scope = self._fresh()
            span = scope._open()
            if self._capture_args and self._input is None:
                span.set_input(_bound_arguments(signature, args, kwargs))
            return scope, span

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def async_wrapper(*args: Any, **kwargs: Any) -> Any:
                scope, span = begin(args, kwargs)
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as exc:
                    scope._close(exc)
                    raise
                if self._capture_result:
                    span.set_output(result)
                scope._close(None)
                return result

            return cast(F, async_wrapper)

        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            scope, span = begin(args, kwargs)
            try:
                result = fn(*args, **kwargs)
            except BaseException as exc:
                scope._close(exc)
                raise
            if self._capture_result:
                span.set_output(result)
            scope._close(None)
            return result

        return cast(F, wrapper)


def _signature(fn: Callable[..., Any]) -> inspect.Signature | None:
    try:
        return inspect.signature(fn)
    except (TypeError, ValueError):
        return None


def _bound_arguments(
    signature: inspect.Signature | None, args: tuple[Any, ...], kwargs: dict[str, Any]
) -> dict[str, Any]:
    if signature is None:
        return {"args": list(args), "kwargs": kwargs}
    try:
        bound = signature.bind_partial(*args, **kwargs)
    except TypeError:
        return {"args": list(args), "kwargs": kwargs}
    return {k: v for k, v in bound.arguments.items() if k not in ("self", "cls")}


def _check_endpoint(endpoint: str, allow_insecure: bool) -> None:
    parts = urlsplit(endpoint)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError(f"endpoint must be an http(s) URL, got {endpoint!r}")
    if parts.username or parts.password:
        raise ValueError("endpoint must not contain credentials; pass api_key instead")
    if parts.scheme == "http" and parts.hostname not in _LOCAL_HOSTS and not allow_insecure:
        raise ValueError(
            "endpoint must use https unless it is localhost; pass allow_insecure=True to override"
        )


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass

import pytest

from conftest import Recorder
from tracelyth import Redactor, Tracelyth
from tracelyth._json import MAX_STRING, TOO_DEEP, to_json
from tracelyth._redact import Capture

SECRETS = {
    "email": "contact alice@example.com now",
    "bearer": "Authorization: Bearer abcdefghijklmnop",
    "api_key": "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    "tracelyth_key": "tlk_AbCd1234_" + "y" * 43,
    "aws_key": "AKIAABCDEFGHIJKLMNOP",
    "github_token": "ghp_" + "a" * 36,
    "slack_token": "xoxb-1234567890-abcdef",
    "jwt": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0",
    "card": "card 4111 1111 1111 1111 exp",
    "private_key": "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
}


@pytest.mark.parametrize(("label", "text"), SECRETS.items())
def test_redacts_common_secrets(label: str, text: str) -> None:
    redacted = Redactor().redact_text(text)
    assert f"[REDACTED:{label}]" in redacted


def test_does_not_redact_numbers_that_fail_luhn() -> None:
    assert Redactor().redact_text("order 1234 5678 9012 3456") == "order 1234 5678 9012 3456"


def test_custom_patterns() -> None:
    redactor = Redactor([r"EMP-\d{6}"])
    assert redactor.redact_text("employee EMP-123456") == "employee [REDACTED:custom_0]"


def test_sensitive_keys_are_redacted_whole() -> None:
    capture = Capture("redacted", Redactor())
    value = capture.value({"password": "hunter2", "Api-Key": "abc", "user": "bob"})
    assert value == {"password": "[REDACTED]", "Api-Key": "[REDACTED]", "user": "bob"}


def test_capture_modes() -> None:
    value = {"question": "email me at alice@example.com", "n": 3}
    redactor = Redactor()
    assert Capture("none", redactor).value(value) is None
    assert Capture("metadata", redactor).value(value) == {
        "type": "dict",
        "length": 2,
        "keys": ["question", "n"],
    }
    assert Capture("redacted", redactor).value(value) == {
        "question": "email me at [REDACTED:email]",
        "n": 3,
    }
    assert Capture("full", redactor).value(value) == value


def test_error_messages_follow_the_capture_mode() -> None:
    redactor = Redactor()
    assert Capture("metadata", redactor).message("secret") == "[not captured]"
    assert Capture("redacted", redactor).message("to a@b.co") == "to [REDACTED:email]"


def test_invalid_capture_mode_is_rejected() -> None:
    with pytest.raises(ValueError, match="capture"):
        Tracelyth(api_key="x", capture="everything")  # type: ignore[arg-type]


def test_metadata_mode_records_no_content(
    make_client: Callable[..., Tracelyth], recorder: Recorder
) -> None:
    tl = make_client(capture="metadata")

    @tl.span("tool", kind="tool")
    def tool(query: str) -> str:
        return "private result"

    tool("private question")
    tl.flush(2)
    body = json.dumps(recorder.bodies)
    assert "private" not in body


def test_to_json_bounds_depth_strings_and_items() -> None:
    deep: object = "leaf"
    for _ in range(20):
        deep = [deep]
    out = to_json(deep)
    for _ in range(8):
        assert isinstance(out, list)
        out = out[0]
    assert out == TOO_DEEP

    long = to_json("x" * (MAX_STRING + 50))
    assert isinstance(long, str)
    assert long.endswith("[truncated 50 chars]")

    many = to_json(list(range(500)))
    assert isinstance(many, list)
    assert len(many) == 201


def test_to_json_handles_awkward_values() -> None:
    @dataclass
    class Point:
        x: int
        y: float

    class Model:
        def model_dump(self) -> dict[str, object]:
            return {"a": 1}

    class Opaque:
        def __repr__(self) -> str:
            raise RuntimeError("no repr")

    assert to_json(Point(1, 2.5)) == {"x": 1, "y": 2.5}
    assert to_json(Model()) == {"a": 1}
    assert to_json(float("nan")) == "nan"
    assert to_json(b"abc") == "<3 bytes>"
    assert to_json({1: (1, 2)}) == {"1": [1, 2]}
    assert to_json(Opaque()) == "<unrepresentable Opaque>"
    json.dumps(to_json({"set": {3, 1, 2}}))


def test_oversized_values_are_replaced_with_a_summary() -> None:
    capture = Capture("full", Redactor())
    value = capture.value(["y" * 5000 for _ in range(100)])
    assert isinstance(value, dict)
    assert value["truncated"] is True

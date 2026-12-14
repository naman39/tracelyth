"""Runs the shared conformance vectors in spec/policy-vectors.json."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from tracelyth._policy import ResourceError, evaluate, normalize_resource, parse_policies

SPEC = Path(__file__).resolve().parents[3] / "spec" / "policy-vectors.json"
VECTORS: dict[str, Any] = json.loads(SPEC.read_text(encoding="utf-8"))


def _text(case: dict[str, Any], key: str) -> Any:
    repeat = case.get(f"{key}_repeat")
    if repeat is not None:
        return repeat["text"] * repeat["count"]
    return case.get(key)


@pytest.mark.parametrize("case", VECTORS["normalization"], ids=lambda c: c["name"])
def test_normalization(case: dict[str, Any]) -> None:
    value = _text(case, "input")
    if case.get("error"):
        with pytest.raises(ResourceError):
            normalize_resource(value)
    else:
        assert normalize_resource(value) == _text(case, "output")


@pytest.mark.parametrize("case", VECTORS["evaluation"], ids=lambda c: c["name"])
def test_evaluation(case: dict[str, Any]) -> None:
    policies = case["policies"]
    policy_set = None if policies is None else parse_policies(policies)
    call = case["call"]
    result = evaluate(
        policy_set,
        tool=call["tool"],
        restricted=call.get("restricted", False),
        has_resource="resource" in call,
        resource=call.get("resource"),
    )
    expect = case["expect"]
    assert result.decision == expect["decision"]
    assert result.rule == expect["rule"]
    assert result.policy_name == expect["policy"]
    if "severity" in expect:
        assert result.severity == expect["severity"]

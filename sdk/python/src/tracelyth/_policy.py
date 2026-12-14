"""Policy parsing, resource normalisation and evaluation.

Deterministic and dependency-free. The expected behaviour is pinned by
spec/policy-vectors.json; docs/sdk/policies.md explains it. Enforcement fails closed: a
malformed policy set, an unknown policy type or a resource that cannot be normalised all
deny the call.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Literal

Decision = Literal["allowed", "denied", "monitored"]
Mode = Literal["enforce", "monitor"]
PolicyType = Literal["tool_access", "resource_access"]
Severity = Literal["low", "medium", "high", "critical"]

SEVERITIES: tuple[Severity, ...] = ("low", "medium", "high", "critical")
MAX_RESOURCE_LENGTH = 1024
MAX_PATTERNS = 100
MAX_PATTERN_LENGTH = 200
MAX_NAME_LENGTH = 100

BUILTIN_NO_POLICY = "builtin:no-policy"
BUILTIN_RESTRICTED = "builtin:restricted-default"
BUILTIN_INVALID_RESOURCE = "builtin:invalid-resource"
BUILTIN_EVALUATION_ERROR = "builtin:evaluation-error"

RESOURCE_RULES = {"resource_denied", "resource_not_allowed", "invalid_resource"}

_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_SCHEME = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*:)(.*)$", re.DOTALL)
_REJECTED_CATEGORIES = {"Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp"}


class PolicyError(ValueError):
    """A policy or policy set is malformed."""


class ResourceError(ValueError):
    """A resource cannot be normalised safely."""


# --------------------------------------------------------------------- resources


def normalize_resource(value: object) -> str:
    """Canonical form of a resource identifier, or ResourceError.

    NFKC, trimmed; control and invisible format characters rejected; `\\` treated as `/`;
    repeated `/` collapsed; `.` and `..` resolved, and rejected if they escape the root. A
    leading `scheme:` (such as `internal:`) is the root of what follows it. No URL-decoding.
    """
    if not isinstance(value, str):
        raise ResourceError("resource must be a string")
    if len(value) > MAX_RESOURCE_LENGTH * 4:
        raise ResourceError("resource is too long")
    text = unicodedata.normalize("NFKC", value).strip()
    if not text:
        raise ResourceError("resource is empty")
    if any(unicodedata.category(ch) in _REJECTED_CATEGORIES for ch in text):
        raise ResourceError("resource contains control or invisible characters")

    match = _SCHEME.match(text)
    prefix, path = (match.group(1), match.group(2)) if match else ("", text)
    path = path.replace("\\", "/")
    absolute = path.startswith("/")
    segments: list[str] = []
    for segment in path.split("/"):
        if segment in ("", "."):
            continue
        if segment == "..":
            if not segments:
                raise ResourceError("resource escapes its root")
            segments.pop()
        else:
            segments.append(segment)
    if not segments and not absolute:
        raise ResourceError("resource resolves to nothing")

    result = prefix + ("/" if absolute else "") + "/".join(segments)
    if len(result) > MAX_RESOURCE_LENGTH:
        raise ResourceError("resource is too long")
    return result


# --------------------------------------------------------------------- patterns


@lru_cache(maxsize=4096)
def _compile(pattern: str) -> re.Pattern[str]:
    """`*` matches within one `/` segment, `**` across segments; the rest is literal."""
    out: list[str] = []
    i = 0
    while i < len(pattern):
        if pattern.startswith("/**", i) and i + 3 == len(pattern):
            out.append("(?:/.*)?")  # "dir/**" also matches "dir" itself
            i += 3
        elif pattern.startswith("**/", i) and (i == 0 or pattern[i - 1] in "/:"):
            out.append("(?:.*/)?")  # "**/x" also matches "x"
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out), re.DOTALL)


def matches_allow(patterns: Iterable[str], value: str) -> bool:
    """Allow patterns match exactly (case-sensitive), so they never grant more than written."""
    return any(_compile(p).fullmatch(value) for p in patterns)


def matches_deny(patterns: Iterable[str], value: str) -> bool:
    """Deny patterns ignore case, so `INTERNAL:x` cannot slip past `internal:**`."""
    folded = value.casefold()
    return any(_compile(p.casefold()).fullmatch(folded) for p in patterns)


# --------------------------------------------------------------------- policies


@dataclass(frozen=True)
class Policy:
    name: str
    type: PolicyType
    mode: Mode
    version: int
    severity: Severity
    id: str | None = None
    allow: tuple[str, ...] = ()
    deny: tuple[str, ...] = ()
    default: Literal["allow", "deny"] = "allow"
    tools: tuple[str, ...] = ("*",)


@dataclass(frozen=True)
class PolicySet:
    """Parsed policies. When `error` is set the set is unusable and every call is denied."""

    policies: tuple[Policy, ...] = ()
    error: str | None = None
    revision: int | None = None


def _patterns(
    config: Mapping[str, Any], key: str, default: tuple[str, ...] = ()
) -> tuple[str, ...]:
    if key not in config:
        return default
    value = config[key]
    if not isinstance(value, list) or len(value) > MAX_PATTERNS:
        raise PolicyError(f"config.{key} must be a list of at most {MAX_PATTERNS} patterns")
    for pattern in value:
        if (
            not isinstance(pattern, str)
            or not 1 <= len(pattern) <= MAX_PATTERN_LENGTH
            or pattern != pattern.strip()
            or any(unicodedata.category(ch) == "Cc" for ch in pattern)
        ):
            raise PolicyError(f"config.{key} contains an invalid pattern")
    return tuple(value)


def parse_policy(raw: object) -> Policy | None:
    """Validates one policy (the shape GET /v1/policies serves). None if it is disabled."""
    if not isinstance(raw, Mapping):
        raise PolicyError("a policy must be an object")
    if raw.get("enabled", True) is False:
        return None
    name = raw.get("name")
    if not isinstance(name, str) or not 1 <= len(name) <= MAX_NAME_LENGTH:
        raise PolicyError("policy name is missing or too long")
    policy_type = raw.get("type")
    if policy_type not in ("tool_access", "resource_access"):
        raise PolicyError(f"policy {name!r} has an unknown type")
    mode = raw.get("mode", "enforce")
    if mode not in ("enforce", "monitor"):
        raise PolicyError(f"policy {name!r} has an unknown mode")
    version = raw.get("version", 1)
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise PolicyError(f"policy {name!r} has an invalid version")
    policy_id = raw.get("id")
    policy_id = policy_id if isinstance(policy_id, str) and _UUID.match(policy_id) else None

    config = raw.get("config", {})
    if not isinstance(config, Mapping):
        raise PolicyError(f"policy {name!r} has an invalid config")
    severity = config.get("severity", "high")
    if severity not in SEVERITIES:
        raise PolicyError(f"policy {name!r} has an invalid severity")

    if policy_type == "tool_access":
        allowed_keys = {"allow", "deny", "default", "severity"}
        default = config.get("default", "allow")
        if default not in ("allow", "deny"):
            raise PolicyError(f"policy {name!r} has an invalid default")
        extra = set(config) - allowed_keys
        if extra:
            raise PolicyError(f"policy {name!r} has unknown config fields")
        return Policy(
            name=name,
            type="tool_access",
            mode=mode,
            version=version,
            severity=severity,
            id=policy_id,
            allow=_patterns(config, "allow"),
            deny=_patterns(config, "deny"),
            default=default,
        )

    extra = set(config) - {"tools", "allow", "deny", "severity"}
    if extra:
        raise PolicyError(f"policy {name!r} has unknown config fields")
    tools = _patterns(config, "tools", ("*",))
    if not tools:
        raise PolicyError(f"policy {name!r} must apply to at least one tool")
    return Policy(
        name=name,
        type="resource_access",
        mode=mode,
        version=version,
        severity=severity,
        id=policy_id,
        allow=_patterns(config, "allow"),
        deny=_patterns(config, "deny"),
        tools=tools,
    )


def parse_policies(raw: object, revision: int | None = None) -> PolicySet:
    """Never raises: a malformed set is returned with `error` set, which denies every call."""
    try:
        if not isinstance(raw, list):
            raise PolicyError("policies must be a list")
        parsed = [parse_policy(item) for item in raw]
        policies = tuple(sorted((p for p in parsed if p is not None), key=lambda p: p.name))
        names = [p.name for p in policies]
        if len(names) != len(set(names)):
            raise PolicyError("policy names must be unique")
        return PolicySet(policies=policies, revision=revision)
    except PolicyError as exc:
        return PolicySet(error=str(exc), revision=revision)


# --------------------------------------------------------------------- evaluation


@dataclass(frozen=True)
class GuardDecision:
    decision: Decision
    rule: str | None = None
    policy_name: str | None = None
    policy_id: str | None = None
    policy_version: int | None = None
    policy_type: PolicyType | None = None
    mode: Mode | None = None
    severity: Severity | None = None
    resource: str | None = None

    @property
    def incident_type(self) -> str:
        return "restricted_resource" if self.rule in RESOURCE_RULES else "restricted_tool"


def _builtin(rule: str, name: str, policy_type: PolicyType, resource: str | None) -> GuardDecision:
    return GuardDecision(
        decision="denied",
        rule=rule,
        policy_name=name,
        policy_version=1,
        policy_type=policy_type,
        mode="enforce",
        severity="high",
        resource=resource,
    )


def _from_policy(
    decision: Decision, rule: str, policy: Policy, resource: str | None
) -> GuardDecision:
    return GuardDecision(
        decision=decision,
        rule=rule,
        policy_name=policy.name,
        policy_id=policy.id,
        policy_version=policy.version,
        policy_type=policy.type,
        mode=policy.mode,
        severity=policy.severity,
        resource=resource,
    )


def _most_severe(denials: list[tuple[Policy, str]]) -> tuple[Policy, str]:
    # Policies are sorted by name, and max() keeps the first of equal keys.
    return max(denials, key=lambda d: SEVERITIES.index(d[0].severity))


def evaluate(
    policy_set: PolicySet | None,
    *,
    tool: str,
    restricted: bool = False,
    has_resource: bool = False,
    resource: object = None,
) -> GuardDecision:
    """Decides one tool call. `policy_set` is None when no policies could be obtained."""
    normalized: str | None = None
    if has_resource:
        try:
            normalized = normalize_resource(resource)
        except ResourceError:
            return _builtin("invalid_resource", BUILTIN_INVALID_RESOURCE, "resource_access", None)

    if policy_set is None:
        if restricted:
            return _builtin("no_policy_available", BUILTIN_NO_POLICY, "tool_access", normalized)
        return GuardDecision(decision="allowed", rule="no_policy", resource=normalized)
    if policy_set.error is not None:
        return _builtin("evaluation_error", BUILTIN_EVALUATION_ERROR, "tool_access", normalized)

    try:
        denials: list[tuple[Policy, str]] = []
        explicit_allow: Policy | None = None
        for policy in policy_set.policies:
            if policy.type == "tool_access":
                if matches_deny(policy.deny, tool):
                    denials.append((policy, "tool_denied"))
                elif matches_allow(policy.allow, tool):
                    if policy.mode == "enforce" and explicit_allow is None:
                        explicit_allow = policy
                elif policy.default == "deny":
                    denials.append((policy, "not_in_allowlist"))
            elif policy.type == "resource_access":
                if normalized is None or not matches_deny(policy.tools, tool):
                    continue  # scoping ignores case, so a policy never covers fewer tools
                if matches_deny(policy.deny, normalized):
                    denials.append((policy, "resource_denied"))
                elif policy.allow and not matches_allow(policy.allow, normalized):
                    denials.append((policy, "resource_not_allowed"))
            else:  # pragma: no cover - parse_policy only admits the two types
                raise PolicyError("unknown policy type")
    except Exception:
        return _builtin("evaluation_error", BUILTIN_EVALUATION_ERROR, "tool_access", normalized)

    enforced = [d for d in denials if d[0].mode == "enforce"]
    if enforced:
        policy, rule = _most_severe(enforced)
        return _from_policy("denied", rule, policy, normalized)
    if restricted and explicit_allow is None:
        return _builtin("restricted_default_deny", BUILTIN_RESTRICTED, "tool_access", normalized)
    if denials:
        policy, rule = _most_severe(denials)
        return _from_policy("monitored", rule, policy, normalized)
    if explicit_allow is not None:
        return _from_policy("allowed", "tool_allowed", explicit_allow, normalized)
    return GuardDecision(decision="allowed", resource=normalized)

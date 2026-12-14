# Guard policies

Policies decide whether a tool decorated with `@tl.tool` may run. They are stored on the server, served to the SDK by `GET /v1/policies`, and **evaluated in the agent's process** before the tool body runs.

The exact behaviour is pinned by [`spec/policy-vectors.json`](../../spec/policy-vectors.json). The Python SDK's tests run every vector, and the server's tests check that it accepts and rejects the same policies.

**Scope.** The guard only covers calls that go through `@tl.tool`. Code that reaches the same data another way is not checked. It is a control on the tools you route through it, not a sandbox.

## Declaring tools

```python
from tracelyth import ToolBlockedError, Tracelyth

tl = Tracelyth()  # policies="remote" by default


@tl.tool()
def search_public_documents(query: str) -> list[str]: ...


@tl.tool(restricted=True, resource=lambda doc_id: f"internal:{doc_id}")
def read_internal_document(doc_id: str) -> str: ...


try:
    read_internal_document("board-memo-q3")
except ToolBlockedError as blocked:
    tool_result = f"Tool unavailable: blocked by policy {blocked.policy_name}"
```

- **`restricted=True`.** The tool is denied unless an enforce-mode `tool_access` policy explicitly allows it.
- **`resource=`.** A function called with the tool's arguments. It returns the identifier the tool will touch, such as `internal:board-memo-q3` or `reports/2026/q3.pdf`. The identifier is normalised and checked against `resource_access` policies.
  - If the function raises, or its result cannot be normalised, the call is denied.
- **When a call is denied:**
  - `ToolBlockedError` is raised and the tool body never runs.
  - The span is stored with status `blocked`.
  - An incident with outcome `blocked` is reported.
- **When only monitor-mode policies deny:** the body runs, the span records the decision `monitored`, and an incident with outcome `allowed_monitor` is reported.

## Policy types

### `tool_access`

```json
{
  "name": "restricted-tools",
  "type": "tool_access",
  "mode": "enforce",
  "config": {
    "allow": ["search_public_documents", "read_*"],
    "deny": ["delete_*"],
    "default": "allow",
    "severity": "high"
  }
}
```

| Field | Meaning |
|---|---|
| `allow` | Tools explicitly allowed. This is the only way a `restricted` tool runs, and only in `enforce` mode. |
| `deny` | Tools always denied. Deny beats allow, within a policy and across policies. |
| `default` | `"allow"` (the default) lets other tools through. `"deny"` turns `allow` into an allowlist; other tools are denied with the rule `not_in_allowlist`. |
| `severity` | `low`, `medium`, `high` (the default) or `critical`. Copied to the incident. |

### `resource_access`

```json
{
  "name": "no-internal-documents",
  "type": "resource_access",
  "mode": "enforce",
  "config": {
    "tools": ["*"],
    "deny": ["internal:**", "confidential/**"],
    "allow": [],
    "severity": "critical"
  }
}
```

| Field | Meaning |
|---|---|
| `tools` | Tools the policy applies to (default `["*"]`). It applies only to calls of tools that declare a `resource`. |
| `deny` | Resources always denied. |
| `allow` | If non-empty, an allowlist: other resources are denied with the rule `resource_not_allowed`. |
| `severity` | As above. |

## Patterns

- `*` matches within one `/`-separated segment. `internal:*` matches `internal:memo` but not `internal:archive/memo`.
- `**` matches across segments. A trailing `/**` also matches the directory itself, so `confidential/**` matches `confidential`.
- Everything else is literal. There is no `?`, no character classes and no regular expressions.
- **Deny patterns, and the `tools` list of a resource policy, ignore case.** `INTERNAL:memo` cannot slip past `internal:**`.
- **Allow patterns are case-sensitive,** so they never grant more than was written.

  This deliberately differs from the Phase 0 plan, which made all matching case-sensitive. That would have let a case change bypass a deny rule.

## Resource normalisation

The checks are applied in this order:

1. Unicode NFKC is applied, then surrounding whitespace is trimmed. Fullwidth `ｉｎｔｅｒｎａｌ` becomes `internal`.
2. The call is rejected if the resource contains control, format or other invisible characters: NUL, newlines, zero-width spaces, or bidirectional overrides.
3. A leading `scheme:` (such as `internal:`) is the root of what follows it.
4. `\` is treated as `/`.
5. Repeated `/` are collapsed, and `.` is removed.
6. `..` is resolved. If it would climb above the root, the call is rejected: `internal:../x` is rejected, and `internal:public/../memo` becomes `internal:memo`.
7. The call is rejected if the resource is empty, or longer than 1,024 characters after normalisation.
8. Percent-encoding is **not** decoded: `%2e%2e` stays literal.

The guard checks the **normalised** resource, while the tool body receives its original arguments. Tools that open files or documents should resolve them the same way. `tracelyth.normalize_resource()` is public for this purpose.

## How a decision is made

1. If the call declares a resource that cannot be normalised, it is **denied** (`invalid_resource`).
2. If no policies are available (never fetched, no API key, or server unreachable since start-up):
   - restricted tools are **denied** (`no_policy_available`);
   - other tools are allowed (`no_policy`).
3. If the policy set is malformed, contains an unknown type or field, or evaluation raises, the call is **denied** (`evaluation_error`).
4. Every enabled policy is evaluated:
   - **tool rules:** `tool_denied`, `not_in_allowlist`;
   - **resource rules:** `resource_denied`, `resource_not_allowed`.
5. If any **enforce** policy denies, the call is **denied**. The most severe denial is reported; ties go to the policy whose name sorts first.
6. Otherwise, a **restricted** tool that no enforce-mode `tool_access` policy explicitly allowed is **denied** (`restricted_default_deny`).
7. Otherwise, if any **monitor** policy denies, the call is **monitored**: it runs, and an incident is reported.
8. Otherwise the call is **allowed**. The rule is `tool_allowed` if a policy explicitly allowed the tool.

Denials made without a policy name a built-in pseudo-policy, such as `builtin:restricted-default`, with a null `policy_id`. User policy names may not start with `builtin:`.

## Where policies come from

| `policies=` | Behaviour |
|---|---|
| `"remote"` (default) | Fetched from `GET /v1/policies` on the first guarded call (blocking, 3 s timeout). Then refreshed in the background every 30 s (`policy_refresh_interval`) with `If-None-Match`. `tl.refresh_policies()` forces a refresh. |
| a path | A JSON file: `{"policies": [...]}` or a bare list. A missing or unreadable file denies every guarded call. |
| a list of dicts | Policies given in code. Useful in tests and offline demos. |
| `None` | No policies: restricted tools are denied. |

- **Failed refresh.** If a refresh fails after an earlier success, the last policies received stay in force. Every guarded span records their age in `tracelyth.guard.policy_age_s` and their revision in `tracelyth.guard.policy_revision`.
- **Kill switch.** `TRACELYTH_DISABLED=1` stops telemetry, but not enforcement.

## Managing policies

There is no dashboard UI until Phase 5. The API uses a session cookie and requires a same-origin `Origin` header:

| Method and path | Purpose |
|---|---|
| `GET /api/projects/:projectId/policies` | List all policies, enabled or not, ordered by name |
| `POST /api/projects/:projectId/policies` | Create one. Names are unique per project; at most 50 per project. |
| `PATCH /api/projects/:projectId/policies/:policyId` | Change `enabled`, `mode` or `config`. The type and name cannot change. |
| `GET /v1/policies` | For SDKs (API key). Enabled policies and a revision. `ETag: "rev-N"`; `If-None-Match` answers `304`. |

Policies are disabled, never deleted, so incidents keep pointing at them. Any change that alters a policy increases its `version` and the project's revision.

/**
 * Database schema. Mirrors docs/plan/phase-0.md §9. Generate migrations with
 * `bun run db:generate` after changing this file and commit the SQL.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const tz = (name: string) => timestamp(name, { withTimezone: true });
type JsonObject = Record<string, unknown>;

// ---------------------------------------------------------------- enums

export const runStatus = pgEnum("run_status", ["running", "ok", "error"]);
export const spanKind = pgEnum("span_kind", ["agent", "llm", "tool", "retrieval", "custom"]);
export const spanStatus = pgEnum("span_status", ["ok", "error", "blocked"]);
export const guardDecision = pgEnum("guard_decision", ["allowed", "denied", "monitored"]);
export const policyType = pgEnum("policy_type", ["tool_access", "resource_access"]);
export const enforcementMode = pgEnum("enforcement_mode", ["enforce", "monitor"]);
export const severity = pgEnum("severity", ["low", "medium", "high", "critical"]);
export const incidentType = pgEnum("incident_type", ["restricted_tool", "restricted_resource"]);
export const incidentOutcome = pgEnum("incident_outcome", ["blocked", "allowed_monitor"]);
export const analysisStatus = pgEnum("analysis_status", [
  "pending",
  "completed",
  "failed",
  "rejected",
]);

// ---------------------------------------------------------------- identity

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`),
    check("users_email_length", sql`char_length(${t.email}) between 3 and 254`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the session token, hex. The raw token exists only in the cookie. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: tz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    /** Bumped on every policy change; served as the ETag of GET /v1/policies. */
    policyRevision: integer("policy_revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index("projects_owner_idx").on(t.ownerId),
    check("projects_name_length", sql`char_length(${t.name}) between 1 and 100`),
    check("projects_description_length", sql`char_length(${t.description}) <= 1000`),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Public, non-secret part of the key shown in the UI, e.g. tlk_7Hq2Kx9p. */
    prefix: text("prefix").notNull().unique(),
    /** SHA-256 of the full key. */
    keyHash: bytea("key_hash").notNull().unique(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
  },
  (t) => [
    index("api_keys_project_idx").on(t.projectId),
    check("api_keys_name_length", sql`char_length(${t.name}) between 1 and 100`),
  ],
);

// ---------------------------------------------------------------- telemetry

export const traces = pgTable(
  "traces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    rootSpanId: text("root_span_id"),
    agentName: text("agent_name"),
    status: runStatus("status").notNull().default("running"),
    startedAt: tz("started_at").notNull(),
    endedAt: tz("ended_at"),
    durationMs: integer("duration_ms"),
    spanCount: integer("span_count").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    /** Null when any model in the trace has no known price. */
    estimatedCostUsd: numeric("estimated_cost_usd", { precision: 14, scale: 6 }),
    incidentCount: integer("incident_count").notNull().default(0),
    blockedCount: integer("blocked_count").notNull().default(0),
    metadata: jsonb("metadata").$type<JsonObject>().notNull().default({}),
    firstReceivedAt: tz("first_received_at").notNull().defaultNow(),
    updatedAt: tz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("traces_project_trace_uq").on(t.projectId, t.traceId),
    index("traces_project_started_idx").on(t.projectId, t.startedAt.desc(), t.id.desc()),
    index("traces_project_status_idx").on(t.projectId, t.status, t.startedAt.desc()),
    index("traces_project_agent_idx").on(t.projectId, t.agentName, t.startedAt.desc()),
    index("traces_project_incidents_idx")
      .on(t.projectId, t.startedAt.desc())
      .where(sql`${t.incidentCount} > 0`),
    check("traces_trace_id_format", sql`${t.traceId} ~ '^[0-9a-f]{32}$'`),
  ],
);

export const spans = pgTable(
  "spans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    tracePk: uuid("trace_pk")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    spanId: text("span_id").notNull(),
    /** No foreign key: a parent may arrive after its child. */
    parentSpanId: text("parent_span_id"),
    name: text("name").notNull(),
    kind: spanKind("kind").notNull(),
    status: spanStatus("status").notNull(),
    startedAt: tz("started_at").notNull(),
    endedAt: tz("ended_at").notNull(),
    durationMs: integer("duration_ms").notNull(),
    model: text("model"),
    toolName: text("tool_name"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    guardDecision: guardDecision("guard_decision"),
    /** Already redacted by the SDK. Untrusted: render as text only. */
    input: jsonb("input").$type<unknown>(),
    output: jsonb("output").$type<unknown>(),
    error: jsonb("error").$type<JsonObject>(),
    attributes: jsonb("attributes").$type<JsonObject>().notNull().default({}),
    receivedAt: tz("received_at").notNull().defaultNow(),
  },
  (t) => [
    unique("spans_trace_span_uq").on(t.tracePk, t.spanId),
    index("spans_trace_started_idx").on(t.tracePk, t.startedAt),
    index("spans_project_tool_idx")
      .on(t.projectId, t.toolName)
      .where(sql`${t.toolName} is not null`),
    check("spans_span_id_format", sql`${t.spanId} ~ '^[0-9a-f]{16}$'`),
    check(
      "spans_parent_span_id_format",
      sql`${t.parentSpanId} is null or ${t.parentSpanId} ~ '^[0-9a-f]{16}$'`,
    ),
    check("spans_time_order", sql`${t.endedAt} >= ${t.startedAt}`),
  ],
);

// ---------------------------------------------------------------- security

export const securityPolicies = pgTable(
  "security_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: policyType("type").notNull(),
    /** Validated per policy type before every write. */
    config: jsonb("config").$type<JsonObject>().notNull(),
    mode: enforcementMode("mode").notNull().default("enforce"),
    enabled: boolean("enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: tz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("security_policies_project_name_uq").on(t.projectId, t.name),
    check("security_policies_name_length", sql`char_length(${t.name}) between 1 and 100`),
  ],
);

export const securityIncidents = pgTable(
  "security_incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Generated by the SDK; makes retried uploads idempotent. */
    clientIncidentId: uuid("client_incident_id").notNull(),
    tracePk: uuid("trace_pk")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    /** No foreign key: the span may arrive after the incident. */
    spanId: text("span_id").notNull(),
    policyId: uuid("policy_id").references(() => securityPolicies.id, { onDelete: "set null" }),
    /** Policy name, type, version, mode and matched rule at decision time. */
    policySnapshot: jsonb("policy_snapshot").$type<JsonObject>().notNull(),
    severity: severity("severity").notNull(),
    type: incidentType("type").notNull(),
    toolName: text("tool_name").notNull(),
    resource: text("resource"),
    outcome: incidentOutcome("outcome").notNull(),
    reportedBy: text("reported_by").notNull().default("sdk"),
    evidence: jsonb("evidence").$type<JsonObject>().notNull().default({}),
    occurredAt: tz("occurred_at").notNull(),
    receivedAt: tz("received_at").notNull().defaultNow(),
  },
  (t) => [
    unique("security_incidents_project_client_uq").on(t.projectId, t.clientIncidentId),
    index("security_incidents_project_occurred_idx").on(t.projectId, t.occurredAt.desc()),
    index("security_incidents_trace_idx").on(t.tracePk),
    check("security_incidents_reported_by", sql`${t.reportedBy} in ('sdk')`),
  ],
);

export const incidentAnalyses = pgTable(
  "incident_analyses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => securityIncidents.id, { onDelete: "cascade" }),
    status: analysisStatus("status").notNull(),
    model: text("model"),
    promptVersion: text("prompt_version").notNull(),
    /** Schema-validated structured output. AI-generated: never treat as fact. */
    result: jsonb("result").$type<JsonObject>(),
    evidenceSpanIds: text("evidence_span_ids").array().notNull().default(sql`'{}'::text[]`),
    failureReason: text("failure_reason"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    completedAt: tz("completed_at"),
  },
  (t) => [
    index("incident_analyses_incident_idx").on(t.incidentId, t.createdAt.desc()),
    // At most one write-up in progress per incident, even when requests race.
    uniqueIndex("incident_analyses_one_pending_uq")
      .on(t.incidentId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

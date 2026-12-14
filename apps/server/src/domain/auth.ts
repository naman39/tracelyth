import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { sessions, users } from "../db/schema";
import { randomToken, sha256Hex } from "../lib/crypto";
import type { SessionUser } from "../lib/http";

const ARGON2 = { algorithm: "argon2id" } as const;

let dummyHash: Promise<string> | null = null;
/** A real argon2id hash to verify against when the email is unknown, so timing does not reveal accounts. */
function getDummyHash(): Promise<string> {
  dummyHash ??= Bun.password.hash(randomToken(16), ARGON2);
  return dummyHash;
}

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, ARGON2);
}

/** Inserts a user. The email must already be normalised (trimmed, lower-cased). */
export async function createUser(db: Database, email: string, password: string) {
  const [user] = await db
    .insert(users)
    .values({ email, passwordHash: await hashPassword(password) })
    .returning({ id: users.id, email: users.email });
  if (!user) throw new Error("insert returned no row");
  return user;
}

/** Returns the user when the credentials match, otherwise null. Always spends one argon2 verification. */
export async function verifyCredentials(
  db: Database,
  email: string,
  password: string,
): Promise<SessionUser | null> {
  const [user] = await db
    .select({ id: users.id, email: users.email, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.toLowerCase()))
    .limit(1);

  const valid = await Bun.password.verify(password, user?.passwordHash ?? (await getDummyHash()));
  return user && valid ? { id: user.id, email: user.email } : null;
}

/** Creates a session and returns the raw token for the cookie. Only its hash is stored. */
export async function createSession(
  db: Database,
  userId: string,
  ttlHours: number,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + ttlHours * 3_600_000);
  await db.insert(sessions).values({ id: sha256Hex(token), userId, expiresAt });
  // Opportunistic clean-up of this user's expired sessions.
  await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
  return { token, expiresAt };
}

export async function findSessionUser(db: Database, token: string): Promise<SessionUser | null> {
  const [row] = await db
    .select({ id: users.id, email: users.email })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sha256Hex(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

export async function deleteSession(db: Database, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sha256Hex(token)));
}

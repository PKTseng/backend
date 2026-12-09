import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import type { RequestHandler, Response } from "express";
import { Router } from "express";
import type { CatalogDatabase } from "./catalog.js";
import { parseJsonBody, requireJson } from "./http-json.js";

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const SESSION_TTL_SECONDS = 3600;

export type AuthUser = { id: number; email: string };
export type AuthLocals = { authUser?: AuthUser; sessionTokenHash?: string };

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (!storedHash) {
    await scryptAsync(password, DUMMY_SALT);
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    await scryptAsync(password, DUMMY_SALT);
    return false;
  }
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  if (salt.length !== 16 || expected.length !== SCRYPT_KEY_LENGTH) {
    await scryptAsync(password, DUMMY_SALT);
    return false;
  }
  const actual = await scryptAsync(password, salt);
  return timingSafeEqual(actual, expected);
}

export function hashSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return undefined;
  }
  return normalized;
}

function validatePassword(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.length < 8 || value.length > 128) return undefined;
  return value;
}

function parseCredentials(body: unknown): { email: string; password: string } | undefined {
  if (typeof body !== "object" || body === null || Object.keys(body).length !== 2) return undefined;
  const candidate = body as { email?: unknown; password?: unknown };
  const email = normalizeEmail(candidate.email);
  const password = validatePassword(candidate.password);
  if (!email || !password) return undefined;
  return { email, password };
}

export async function createSession(
  database: CatalogDatabase,
  userId: number,
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<{ token: string; expiresAt: string }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(token);
  const { rows } = await database.query<{ expiresAt: Date }>(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))
     RETURNING expires_at AS "expiresAt"`,
    [tokenHash, userId, ttlSeconds],
  );
  return { token, expiresAt: rows[0].expiresAt.toISOString() };
}

export async function findSessionUser(
  database: CatalogDatabase,
  rawToken: string,
): Promise<(AuthUser & { tokenHash: string }) | undefined> {
  const tokenHash = hashSessionToken(rawToken);
  const { rows } = await database.query<AuthUser & { tokenHash: string }>(
    `SELECT u.id, u.email, s.token_hash AS "tokenHash"
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  return rows[0];
}

export function extractBearerToken(authorizationHeader: string | undefined): string | undefined {
  if (!authorizationHeader) return undefined;
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,256})$/.exec(authorizationHeader.trim());
  return match?.[1];
}

export function getAuthUser(res: Response): AuthUser {
  const locals = res.locals as AuthLocals;
  if (!locals.authUser) {
    throw new Error("Missing authenticated user in response locals");
  }
  return locals.authUser;
}

export function requireAuth(database: CatalogDatabase): RequestHandler {
  return async (req, res, next) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="system-design-lab"');
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const session = await findSessionUser(database, token);
    if (!session) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="system-design-lab", error="invalid_token"');
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const locals = res.locals as AuthLocals;
    locals.authUser = { id: session.id, email: session.email };
    locals.sessionTokenHash = session.tokenHash;
    next();
  };
}

export function createAuthRouter(database: CatalogDatabase) {
  const router = Router();

  router.post("/register", requireJson, parseJsonBody, async (req, res) => {
    const creds = parseCredentials(req.body);
    if (!creds) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const passwordHash = await hashPassword(creds.password);
    try {
      const { rows } = await database.query<AuthUser>(
        `INSERT INTO users (email, password_hash)
         VALUES ($1, $2)
         RETURNING id, email`,
        [creds.email, passwordHash],
      );
      res.status(201).json(rows[0]);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        res.status(409).json({ error: "email_taken" });
        return;
      }
      throw error;
    }
  });

  router.post("/login", requireJson, parseJsonBody, async (req, res) => {
    const creds = parseCredentials(req.body);
    if (!creds) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const { rows } = await database.query<{ id: number; email: string; passwordHash: string | null }>(
      `SELECT id, email, password_hash AS "passwordHash"
       FROM users
       WHERE lower(email) = $1`,
      [creds.email],
    );
    const user = rows[0];
    const verified = await verifyPassword(creds.password, user?.passwordHash ?? null);
    if (!user || !verified) {
      res.status(401).json({ error: "invalid_credentials" });
      return;
    }
    const session = await createSession(database, user.id);
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: { id: user.id, email: user.email },
    });
  });

  router.get("/me", requireAuth(database), (_req, res) => {
    res.json(getAuthUser(res));
  });

  router.post("/logout", requireAuth(database), async (_req, res) => {
    const locals = res.locals as AuthLocals;
    if (locals.sessionTokenHash) {
      await database.query("DELETE FROM sessions WHERE token_hash = $1", [locals.sessionTokenHash]);
    }
    res.status(204).end();
  });

  return router;
}

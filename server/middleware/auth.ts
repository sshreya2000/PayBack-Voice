import type { NextFunction, Request, Response } from 'express';
import type { Auth, DecodedIdToken } from 'firebase-admin/auth';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

export interface RawBodyRequest extends Request {
  rawBody?: string;
}

export function createRequireAuth(adminAuth: Auth) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Missing Bearer token.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Unauthorized: Empty Bearer token.' });
      return;
    }
    try {
      req.user = await adminAuth.verifyIdToken(token);
      next();
    } catch (err) {
      console.error('Firebase ID token verification failed:', err);
      res.status(401).json({ error: 'Unauthorized: Invalid or expired authentication token.' });
    }
  };
}

export function createRateLimiter() {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return function checkRateLimit(uid: string, limit = 60): boolean {
    const now = Date.now();
    const bucket = buckets.get(uid);
    if (!bucket || now > bucket.resetAt) {
      buckets.set(uid, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (bucket.count >= limit) return false;
    bucket.count += 1;
    return true;
  };
}

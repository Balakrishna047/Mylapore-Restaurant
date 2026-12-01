import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

const logger = new Logger('Access');

/**
 * Gives every request a correlation id (x-request-id), echoes it back, and writes one access-log line per
 * request. The query string is deliberately NOT logged: it can carry order access tokens and emails.
 * Slow (>2s) and failing (5xx) requests are logged at warn/error so they are easy to alert on.
 */
export function requestContext(req: Request, res: Response, next: NextFunction) {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  (req as any).requestId = id;
  res.setHeader('x-request-id', id);

  const started = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - started;
    const path = (req.originalUrl || req.url || '').split('?')[0];
    const line = `${id} ${req.method} ${path} ${res.statusCode} ${ms}ms`;
    if (res.statusCode >= 500) logger.error(line);
    else if (ms > 2000) logger.warn(`SLOW ${line}`);
    else logger.log(line);
  });
  next();
}

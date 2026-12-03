import compression from 'compression';
import type { Request, RequestHandler, Response } from 'express';
import { constants } from 'node:zlib';

/**
 * Response compression (ch.45). Brotli when the client accepts it, else gzip.
 *
 * - Bodies under 1 KiB are sent as-is (headers would cost more than they save).
 * - /api/v1/auth/* is never compressed: those responses carry access tokens
 *   and are partly shaped by request input, the precondition of BREACH-style
 *   length side channels. They are small (< 1 KiB) anyway.
 * - Brotli quality 5: on-the-fly compression for every request; higher levels
 *   cost noticeably more CPU for a few percent of size.
 * - HTTP_COMPRESSION=false turns it off (a reverse proxy may compress instead).
 */
export const UNCOMPRESSED_PATHS = /^\/api\/v1\/auth(\/|$)/;

export const COMPRESSION_THRESHOLD_BYTES = 1024;
export const BROTLI_QUALITY = 5;

export function shouldCompress(req: Request, res: Response): boolean {
  if (UNCOMPRESSED_PATHS.test(req.path)) return false;
  return compression.filter(req, res);
}

export function httpCompression(): RequestHandler {
  return compression({
    threshold: COMPRESSION_THRESHOLD_BYTES,
    filter: shouldCompress,
    brotli: { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } },
  }) as RequestHandler;
}

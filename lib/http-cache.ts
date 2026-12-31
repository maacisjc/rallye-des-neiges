import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';

interface JsonEtagOptions {
  /** Valeur optionnelle à hasher à la place du payload complet (ex. pour ignorer un horodatage volatil). */
  fingerprintSource?: unknown;
  /** En-tête Cache-Control (par défaut : validation conditionnelle privée). */
  cacheControl?: string;
  /** En-têtes supplémentaires éventuels. */
  headers?: Record<string, string>;
}

/**
 * Génère un ETag faible (W/"...") et renvoie `304 Not Modified` (0 octet)
 * lorsque le client envoie un `If-None-Match` correspondant.
 */
export function jsonWithEtag<T>(
  req: Request,
  payload: T,
  options?: JsonEtagOptions
): NextResponse {
  const hashTarget =
    options && 'fingerprintSource' in options
      ? options.fingerprintSource
      : payload;
  const serializedForHash = JSON.stringify(hashTarget);
  const digest = createHash('sha1').update(serializedForHash).digest('base64url').slice(0, 22);
  const etag = `W/"${digest}"`;

  const cacheControl = options?.cacheControl ?? 'private, no-cache';
  const baseHeaders: Record<string, string> = {
    ETag: etag,
    'Cache-Control': cacheControl,
    Vary: 'Cookie',
    ...(options?.headers ?? {}),
  };

  const ifNoneMatch = req.headers.get('if-none-match');
  if (ifNoneMatch) {
    const candidates = ifNoneMatch.split(',').map((part) => part.trim());
    if (
      candidates.includes('*') ||
      candidates.includes(etag) ||
      candidates.includes(`"${digest}"`)
    ) {
      return new NextResponse(null, {
        status: 304,
        headers: baseHeaders,
      });
    }
  }

  return NextResponse.json(payload, {
    status: 200,
    headers: baseHeaders,
  });
}

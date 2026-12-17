/**
 * 기기 간 데이터 동기화 (혼자 쓰는 용도)
 *
 * - GET  /api/sync → { updatedAt, state } | { updatedAt: null }
 * - PUT  /api/sync ← { updatedAt, state }
 *
 * 인증: Authorization: Bearer <SYNC_SECRET>
 * 저장: KV 키 하나에 앱 상태 전체(JSON). 충돌은 클라이언트에서 updatedAt 기준 LWW.
 */

interface Env {
  SYNC_KV: KVNamespace;
  SYNC_SECRET: string;
}

const KV_KEY = 'state';
const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/** 길이 노출을 줄인 상수 시간 비교 */
function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function authorized(request: Request, env: Env): boolean {
  if (!env.SYNC_SECRET) return false;
  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return token.length > 0 && safeEqual(token, env.SYNC_SECRET);
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.SYNC_KV) return json({ error: 'sync_not_configured' }, 503);
  if (!authorized(request, env)) return json({ error: 'unauthorized' }, 401);

  const raw = await env.SYNC_KV.get(KV_KEY);
  if (!raw) return json({ updatedAt: null });
  return new Response(raw, { headers: JSON_HEADERS });
};

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.SYNC_KV) return json({ error: 'sync_not_configured' }, 503);
  if (!authorized(request, env)) return json({ error: 'unauthorized' }, 401);

  let body: { updatedAt?: unknown; state?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  if (typeof body.updatedAt !== 'number' || typeof body.state !== 'object' || body.state === null) {
    return json({ error: 'invalid_body' }, 400);
  }

  await env.SYNC_KV.put(KV_KEY, JSON.stringify({ updatedAt: body.updatedAt, state: body.state }));
  return json({ ok: true, updatedAt: body.updatedAt });
};

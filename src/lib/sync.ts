/**
 * 기기 간 동기화 클라이언트 (Cloudflare KV + /api/sync)
 *
 * - 동기화 키가 없으면 아무것도 하지 않는다 (로컬 전용 동작 유지)
 * - lastEdit: 이 기기에서 마지막으로 수정한 시각
 * - remoteSeen: 서버와 마지막으로 맞춘 서버 데이터의 updatedAt
 * - lastEdit > remoteSeen 이면 아직 안 올린 변경이 있음 (dirty)
 */

import type { AppState } from '@/lib/types';

const KEY_STORAGE = '9todo_sync_key';
const META_STORAGE = '9todo_sync_meta';
const ENDPOINT = '/api/sync';

export interface SyncMeta {
  lastEdit: number;
  remoteSeen: number;
  lastSyncedAt: number | null; // 마지막 성공 시각 (표시용)
}

export interface RemoteSnapshot {
  updatedAt: number | null;
  state?: AppState;
}

export class SyncAuthError extends Error {}

export function getSyncKey(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(KEY_STORAGE) || null;
}

export function setSyncKey(key: string | null): void {
  if (key) localStorage.setItem(KEY_STORAGE, key);
  else localStorage.removeItem(KEY_STORAGE);
}

export function getSyncMeta(): SyncMeta {
  try {
    const raw = localStorage.getItem(META_STORAGE);
    if (raw) return { lastEdit: 0, remoteSeen: 0, lastSyncedAt: null, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { lastEdit: 0, remoteSeen: 0, lastSyncedAt: null };
}

export function setSyncMeta(patch: Partial<SyncMeta>): SyncMeta {
  const next = { ...getSyncMeta(), ...patch };
  localStorage.setItem(META_STORAGE, JSON.stringify(next));
  return next;
}

export function clearSyncMeta(): void {
  localStorage.removeItem(META_STORAGE);
}

async function request(key: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(ENDPOINT, {
    ...init,
    cache: 'no-store',
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${key}` },
  });
  if (res.status === 401) throw new SyncAuthError('unauthorized');
  if (!res.ok) throw new Error(`sync ${res.status}`);
  return res;
}

export async function fetchRemote(key: string): Promise<RemoteSnapshot> {
  const res = await request(key);
  return (await res.json()) as RemoteSnapshot;
}

export async function pushRemote(key: string, updatedAt: number, state: AppState): Promise<void> {
  await request(key, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updatedAt, state }),
  });
}

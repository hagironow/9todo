/**
 * 기기 간 동기화용 항목 단위 병합
 *
 * - 항목(투두·프로젝트·노트 등)마다 마지막 수정 시각 `_m`을 찍는다
 * - 삭제는 `_del[id] = 삭제 시각` 으로 남겨서 다른 기기에서 되살아나지 않게 한다
 * - 항목이 아닌 값(목표 나침반, 테마 등)은 `_sm`(마지막 수정 시각)이 더 최신인 쪽을 쓴다
 *
 * 두 기기에서 서로 다른 항목을 고치면 둘 다 살아남고,
 * 같은 항목을 고치면 나중에 고친 쪽이 이긴다.
 */

import type { AppState, Task } from '@/lib/types';

const COLLECTIONS = [
  'projects',
  'tasks',
  'routines',
  'routineInstances',
  'habits',
  'notes',
  'goalTasks',
  'retrospectives',
] as const;

type CollectionKey = (typeof COLLECTIONS)[number];
type Entity = { id: string; _m?: number };
type SyncFields = { _del?: Record<string, number>; _sm?: number };
type SyncedState = AppState & SyncFields;

const META_KEYS = new Set<string>([...COLLECTIONS, '_del', '_sm']);
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function list(s: AppState, key: CollectionKey): Entity[] {
  return ((s as unknown as Record<string, unknown>)[key] as Entity[] | undefined) ?? [];
}

/** prev → next 사이에 바뀐 항목에 수정 시각을 찍고, 사라진 항목은 삭제 기록을 남긴다 */
export function stampChanges(prev: AppState, next: AppState, now = Date.now()): AppState {
  if (prev === next) return next;
  const p = prev as SyncedState;
  const out: Record<string, unknown> = { ...next };
  let del: Record<string, number> | null = null;

  for (const key of COLLECTIONS) {
    const before = list(prev, key);
    const after = list(next, key);
    if (before === after) continue;
    const prevById = new Map(before.map((e) => [e.id, e]));
    out[key] = after.map((e) => (prevById.get(e.id) === e ? e : { ...e, _m: now }));
    const nextIds = new Set(after.map((e) => e.id));
    for (const e of before) {
      if (!nextIds.has(e.id)) {
        del ??= { ...(p._del ?? {}) };
        del[e.id] = now;
      }
    }
  }
  if (del) out._del = del;

  // 항목이 아닌 값이 바뀌었으면 _sm 갱신
  const n = next as unknown as Record<string, unknown>;
  const pr = prev as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(n), ...Object.keys(pr)])) {
    if (META_KEYS.has(k)) continue;
    if (n[k] !== pr[k]) {
      out._sm = now;
      break;
    }
  }
  return out as unknown as AppState;
}

/** 같은 반복 투두가 같은 날짜에 두 번 생긴 경우 하나만 남긴다 (완료된 것 > 최근 수정 순) */
function dedupeRecurring(tasks: Task[]): Task[] {
  const best = new Map<string, Task>();
  for (const t of tasks) {
    if (!t.recurrenceParentId || !t.date) continue;
    const key = `${t.recurrenceParentId}__${t.date}`;
    const cur = best.get(key);
    if (!cur) {
      best.set(key, t);
      continue;
    }
    const score = (x: Task) => [x.completedAt ? 1 : 0, (x as Entity)._m ?? 0] as const;
    const [ac, am] = score(t);
    const [bc, bm] = score(cur);
    if (ac > bc || (ac === bc && am > bm)) best.set(key, t);
  }
  if (best.size === 0) return tasks;
  return tasks.filter((t) => !t.recurrenceParentId || !t.date || best.get(`${t.recurrenceParentId}__${t.date}`) === t);
}

/** 이 기기(local)와 서버(remote) 상태를 합친다. 수정 시각이 같으면 서버 쪽을 따른다. */
export function mergeStates(local: AppState, remote: AppState, now = Date.now()): AppState {
  const l = local as SyncedState;
  const r = remote as SyncedState;

  // 삭제 기록 합치기 (오래된 기록은 정리)
  const del: Record<string, number> = {};
  for (const src of [l._del, r._del]) {
    if (!src) continue;
    for (const [id, at] of Object.entries(src)) {
      if (now - at > TOMBSTONE_TTL_MS) continue;
      if (!(id in del) || at > del[id]) del[id] = at;
    }
  }

  // 항목이 아닌 값: 더 최근에 바뀐 쪽
  const scalarBase = (l._sm ?? 0) > (r._sm ?? 0) ? l : r;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(scalarBase)) {
    if (!META_KEYS.has(k)) out[k] = v;
  }

  for (const key of COLLECTIONS) {
    const localList = list(local, key);
    const remoteList = list(remote, key);
    const localById = new Map(localList.map((e) => [e.id, e]));
    const remoteIds = new Set(remoteList.map((e) => e.id));
    const merged: Entity[] = [];
    const pick = (a: Entity | undefined, b: Entity | undefined): Entity => {
      if (!a) return b!;
      if (!b) return a;
      // 수정 시각을 찍기 전(업데이트 이전) 데이터끼리면 완료된 쪽을 남긴다
      if (a._m === undefined && b._m === undefined) {
        const ac = !!(a as { completedAt?: unknown }).completedAt;
        const bc = !!(b as { completedAt?: unknown }).completedAt;
        if (ac !== bc) return ac ? a : b;
      }
      return (a._m ?? 0) > (b._m ?? 0) ? a : b; // a=이 기기, b=서버. 같으면 서버
    };
    const alive = (e: Entity) => !(e.id in del) || (e._m ?? 0) > del[e.id];
    // 서버 순서를 따르고(기기끼리 순서가 같아야 결과가 수렴), 이 기기에만 있는 항목은 뒤에 붙인다
    for (const e of remoteList) {
      const chosen = pick(localById.get(e.id), e);
      if (alive(chosen)) merged.push(chosen);
    }
    for (const e of localList) {
      if (!remoteIds.has(e.id) && alive(e)) merged.push(e);
    }
    out[key] = key === 'tasks' ? dedupeRecurring(merged as unknown as Task[]) : merged;
  }

  out._del = del;
  out._sm = Math.max(l._sm ?? 0, r._sm ?? 0);
  return out as unknown as AppState;
}

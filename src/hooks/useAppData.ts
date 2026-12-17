'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { nanoid } from 'nanoid';
import { shouldCreateRecurringInstance, createRecurringInstance } from '@/lib/recurrence';
import type {
  AppState,
  Task,
  Routine,
  RoutineInstance,
  Project,
  Note,
  SlotCoord,
  RecurrenceType,
  RetrospectiveEntry,
  RetroScope,
  RetroFields,
  WeekPriority,
  EnergyLevel,
  GoalTask,
  GoalPeriod,
  Habit,
} from '@/lib/types';
import { resolveColor, hexToColorIndex, DEFAULT_THEME } from '@/lib/colors';
import { trackSlotFill, trackTaskComplete, trackRoutineComplete, trackDefer, trackRepeat, trackProjectCreate, trackTaskCreate, trackRetroSave } from '@/lib/analytics';
import { getToday, getWeekKey, getMonthKey } from '@/lib/date';
import { removeCheckedLines } from '@/lib/checklist';
import {
  getSyncKey,
  setSyncKey,
  getSyncMeta,
  setSyncMeta,
  clearSyncMeta,
  fetchRemote,
  pushRemote,
  SyncAuthError,
} from '@/lib/sync';

export type SyncStatus = 'off' | 'syncing' | 'synced' | 'error' | 'auth_error';

const STORAGE_KEY = '9todo_state';
const CONSENT_KEY = '9todo_storage_consent';

export const EMPTY_STATE: AppState = {
  projects: [],
  tasks: [],
  routines: [],
  routineInstances: [],
  habits: [],
  notes: [],
  goalCompass: {
    identity: '',
    goals: {
      today: '',
      week: '',
      month: '',
      quarter: '',
      oneYear: '',
      fiveYear: '',
    },
    affirmation: '',
  },
  goalCompletedDates: [],
  goalTasks: [],
  lastUsedProjectId: null,
  activeProjectFilter: null,
  projectFirstMode: true,
  colorTheme: DEFAULT_THEME,
  retrospectives: [],
};

export function hasStorageConsent(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(CONSENT_KEY) === 'true';
}

export function grantStorageConsent(): void {
  localStorage.setItem(CONSENT_KEY, 'true');
}

/** 마이그레이션: Routine → Task 반복 투두로 변환 */
function migrateRoutinesToTasks(state: AppState): AppState {
  if (!state.routines?.length && !state.routineInstances?.length) return state;

  const newTasks: Task[] = [];

  // Routine → Task (반복 부모)
  for (const r of (state.routines ?? [])) {
    const task: Task = {
      id: r.id, // 기존 ID 유지 (인스턴스 참조 보존)
      type: 'task',
      title: r.title,
      projectId: r.projectId,
      slot: null, // 부모는 슬롯 없음 (인스턴스가 슬롯 차지)
      deferCount: 0,
      continueCount: 0,
      completedAt: null,
      date: null,
      createdAt: r.createdAt,
      recurrence: r.recurrence,
      daysOfWeek: r.daysOfWeek,
      startDate: r.startDate,
      isRecurrenceActive: r.isActive,
      scheduledStartTime: r.scheduledTime,
      defaultSlot: r.defaultSlot,
    };
    newTasks.push(task);
  }

  // RoutineInstance → Task (반복 인스턴스)
  for (const ri of (state.routineInstances ?? [])) {
    const parent = (state.routines ?? []).find((r) => r.id === ri.routineId);
    const task: Task = {
      id: ri.id,
      type: 'task',
      title: parent?.title ?? '(마이그레이션)',
      projectId: parent?.projectId ?? null,
      slot: ri.slot,
      deferCount: ri.deferCount,
      continueCount: 0,
      completedAt: ri.completedAt,
      date: ri.date,
      createdAt: ri.date + 'T00:00:00.000Z',
      recurrenceParentId: ri.routineId,
      scheduledStartTime: parent?.scheduledTime,
    };
    newTasks.push(task);
  }

  return {
    ...state,
    tasks: [...state.tasks, ...newTasks],
    routines: [],
    routineInstances: [],
  };
}

/** 마이그레이션: 백로그 태스크(slot=null)의 date를 null로 변환 */
function migrateBacklogDates(state: AppState): AppState {
  const needsMigration = state.tasks.some((t) => t.slot === null && t.date !== null);
  if (!needsMigration) return state;
  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.slot === null && t.completedAt === null ? { ...t, date: null } : t,
    ),
  };
}

/** 마이그레이션: goalCompass 문자열 목표 → goalTasks 변환 */
function migrateGoalCompassToTasks(state: AppState): AppState {
  if (state.goalTasks?.length) return state; // 이미 마이그레이션됨
  const today = getToday();
  const newGoalTasks: GoalTask[] = [];
  const goals = state.goalCompass?.goals;
  if (!goals) return { ...state, goalTasks: [] };

  if (goals.today) {
    const gt: GoalTask = {
      id: `goal_${nanoid()}`,
      title: goals.today,
      goalPeriod: 'today',
      periodKey: today,
      completedAt: (state.goalCompletedDates ?? []).includes(today) ? new Date().toISOString() : null,
      createdAt: new Date().toISOString(),
    };
    newGoalTasks.push(gt);
  }
  if (goals.week) {
    const gt: GoalTask = {
      id: `goal_${nanoid()}`,
      title: goals.week,
      goalPeriod: 'week',
      periodKey: getWeekKey(today),
      completedAt: null,
      createdAt: new Date().toISOString(),
    };
    newGoalTasks.push(gt);
  }
  if (goals.month) {
    const gt: GoalTask = {
      id: `goal_${nanoid()}`,
      title: goals.month,
      goalPeriod: 'month',
      periodKey: getMonthKey(today),
      completedAt: null,
      createdAt: new Date().toISOString(),
    };
    newGoalTasks.push(gt);
  }

  if (newGoalTasks.length === 0) return { ...state, goalTasks: [] };

  return {
    ...state,
    goalTasks: newGoalTasks,
  };
}

/** 프로젝트 색상을 현재 테마 기반으로 resolve */
function resolveProjectColors(state: AppState): AppState {
  const themeId = state.colorTheme ?? DEFAULT_THEME;
  return {
    ...state,
    colorTheme: themeId,
    projects: state.projects.map((p) => {
      // 마이그레이션: colorIndex가 없으면 기존 hex에서 추론
      const colorIndex = p.colorIndex ?? hexToColorIndex(p.color ?? '#6B7280', themeId);
      return { ...p, colorIndex, color: resolveColor(colorIndex, themeId) };
    }),
  };
}

function migrateHabits(state: AppState): AppState {
  if (!state.habits) {
    return { ...state, habits: [] };
  }
  return state;
}

/** 저장된/원격 상태를 현재 스키마로 정규화 */
function normalizeState(raw: AppState): AppState {
  return migrateHabits(migrateGoalCompassToTasks(migrateBacklogDates(migrateRoutinesToTasks(resolveProjectColors(raw)))));
}

const PUSH_DEBOUNCE_MS = 1500;

/** 사용자가 만든 데이터가 하나라도 있는지 */
function hasContent(s: AppState): boolean {
  return (
    (s.tasks?.length ?? 0) > 0 ||
    (s.projects?.length ?? 0) > 0 ||
    (s.notes?.length ?? 0) > 0 ||
    (s.habits?.length ?? 0) > 0 ||
    (s.goalTasks?.length ?? 0) > 0 ||
    (s.retrospectives?.length ?? 0) > 0
  );
}
const INITIAL_SYNC_TIMEOUT_MS = 4000;

/** 미루기로 만들어진 복제본 찾기. deferredFromId가 없던 예전 데이터는 제목·미룬 횟수로 찾는다 */
function findDeferClone(tasks: Task[], original: Task): Task | undefined {
  return (
    tasks.find((t) => t.deferredFromId === original.id) ??
    tasks
      .filter(
        (t) =>
          t.id !== original.id &&
          !t.deferredFromId &&
          t.origin === 'deferred' &&
          t.title === original.title &&
          t.deferCount === original.deferCount + 1 &&
          t.createdAt >= original.createdAt,
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  );
}

export function importStateFromJSON(json: string): AppState {
  return migrateHabits(migrateBacklogDates(resolveProjectColors(JSON.parse(json) as AppState)));
}

export function useAppData() {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stateRef = useRef<AppState>(EMPTY_STATE);
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncingRef = useRef(false);
  const syncAgainRef = useRef(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('off');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [syncEnabled, setSyncEnabled] = useState(false);

  // ── 기기 동기화 ───────────────────────────────────────────────
  const applyState = useCallback((next: AppState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const syncNow = useCallback(async (): Promise<void> => {
    if (syncingRef.current) {
      syncAgainRef.current = true;
      return;
    }
    syncingRef.current = true;
    try {
      do {
        syncAgainRef.current = false;
        const key = getSyncKey();
        if (!key) {
          setSyncStatus('off');
          return;
        }
        setSyncStatus('syncing');
        try {
          const meta = getSyncMeta();
          const remote = await fetchRemote(key);
          const remoteAt = remote.updatedAt ?? 0;
          const dirty = meta.lastEdit > meta.remoteSeen;
          const now = Date.now();

          if (remote.state && remoteAt > meta.remoteSeen && !(dirty && meta.lastEdit > remoteAt)) {
            // 다른 기기의 변경이 더 최신 → 받아오기
            const next = normalizeState(remote.state);
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
            applyState(next);
            setSyncMeta({ lastEdit: remoteAt, remoteSeen: remoteAt, lastSyncedAt: now });
          } else if (dirty || !remote.state) {
            // 이 기기의 변경이 더 최신(또는 서버가 비어있음) → 올리기
            const editAt = meta.lastEdit || now;
            await pushRemote(key, editAt, stateRef.current);
            setSyncMeta({ lastEdit: Math.max(getSyncMeta().lastEdit, editAt), remoteSeen: editAt, lastSyncedAt: now });
          } else {
            setSyncMeta({ lastSyncedAt: now });
          }
          setLastSyncedAt(now);
          setSyncStatus('synced');
        } catch (err) {
          console.error('[sync]', err);
          setSyncStatus(err instanceof SyncAuthError ? 'auth_error' : 'error');
          return;
        }
      } while (syncAgainRef.current);
    } finally {
      syncingRef.current = false;
    }
  }, [applyState]);

  const schedulePush = useCallback(() => {
    if (!getSyncKey()) return;
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
    pushTimerRef.current = setTimeout(() => void syncNow(), PUSH_DEBOUNCE_MS);
  }, [syncNow]);

  /** 동기화 키 연결. 서버에 데이터가 있으면 그걸 받아오고, 비어있으면 이 기기 데이터를 올린다. */
  const connectSync = useCallback(async (key: string): Promise<boolean> => {
    const trimmed = key.trim();
    if (!trimmed) return false;
    let remoteHasData = false;
    try {
      const remote = await fetchRemote(trimmed); // 키 검증 겸 서버 데이터 확인
      remoteHasData = !!remote.state && hasContent(remote.state);
    } catch (err) {
      setSyncStatus(err instanceof SyncAuthError ? 'auth_error' : 'error');
      return false;
    }
    setSyncKey(trimmed);
    setSyncEnabled(true);
    // 처음 연결: 서버에 데이터가 있으면 서버 우선, 서버가 비어있으면 이 기기 데이터를 올림
    // (빈 기기를 먼저 연결해도 기존 기기 데이터가 빈 값으로 덮이지 않도록)
    const localWins = !remoteHasData && hasContent(stateRef.current);
    setSyncMeta({ lastEdit: localWins ? Date.now() : 0, remoteSeen: 0, lastSyncedAt: null });
    await syncNow();
    return true;
  }, [syncNow]);

  const disconnectSync = useCallback(() => {
    setSyncKey(null);
    setSyncEnabled(false);
    clearSyncMeta();
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
    setLastSyncedAt(null);
    setSyncStatus('off');
  }, []);

  // 초기 로드: localStorage에서 읽고, 동기화 키가 있으면 서버와 맞춘 뒤 로딩 해제
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        let parsed = resolveProjectColors(JSON.parse(raw) as AppState);
        // 마케팅 테스트 데이터 정리 (일회성)
        const before = parsed.tasks.length;
        parsed = { ...parsed, tasks: parsed.tasks.filter((t) => !t.id.startsWith('item_mkt_') && !t.id.startsWith('item_setup_')) };
        if (parsed.tasks.length < before) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
        }
        applyState(normalizeState(parsed));
      }
    } catch (err) {
      console.error('[useAppData] localStorage read error', err);
      setError(String(err));
    }

    if (!getSyncKey()) {
      setLoading(false);
      return;
    }
    setSyncEnabled(true);
    setLastSyncedAt(getSyncMeta().lastSyncedAt);
    // 서버가 느리거나 오프라인이어도 앱은 열리도록 타임아웃
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, INITIAL_SYNC_TIMEOUT_MS));
    void Promise.race([syncNow(), timeout]).finally(() => setLoading(false));
  }, [applyState, syncNow]);

  // 화면에 반영된 상태와 항상 맞춘다 (StrictMode 이중 실행 등으로 어긋나지 않도록)
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // 앱으로 돌아올 때 / 다시 온라인이 될 때 동기화
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncNow();
    };
    const onOnline = () => void syncNow();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [syncNow]);

  // debounce 300ms localStorage 저장 + 서버 업로드 예약
  const persist = useCallback((nextState: AppState) => {
    stateRef.current = nextState;
    setSyncMeta({ lastEdit: Date.now() });
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
      } catch (err) {
        console.error('[useAppData] localStorage write error', err);
      }
    }, 300);
    schedulePush();
  }, [schedulePush]);

  // 상태 업데이트 + 저장
  const update = useCallback(
    (updater: (prev: AppState) => AppState) => {
      setState((prev) => {
        const next = updater(prev);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  // ── Project CRUD ──────────────────────────────────────────────
  const addProject = useCallback(
    (name: string, colorIndex: number) => {
      const project: Project = {
        id: `proj_${nanoid()}`,
        name,
        colorIndex,
        color: '', // resolve below
        createdAt: new Date().toISOString(),
      };
      let resolved = project;
      update((prev) => {
        const themeId = prev.colorTheme ?? DEFAULT_THEME;
        resolved = { ...project, color: resolveColor(colorIndex, themeId) };
        return {
          ...prev,
          projects: [...prev.projects, resolved],
          lastUsedProjectId: project.id,
        };
      });
      trackProjectCreate();
      return resolved;
    },
    [update],
  );

  const removeProject = useCallback(
    (projectId: string) => {
      update((prev) => ({
        ...prev,
        projects: prev.projects.filter((p) => p.id !== projectId),
        // 해당 프로젝트에 속한 태스크/루틴도 함께 삭제
        tasks: prev.tasks.filter((t) => t.projectId !== projectId),
        routines: prev.routines.filter((r) => r.projectId !== projectId),
        lastUsedProjectId:
          prev.lastUsedProjectId === projectId ? null : prev.lastUsedProjectId,
        activeProjectFilter:
          prev.activeProjectFilter === projectId ? null : prev.activeProjectFilter,
      }));
    },
    [update],
  );

  const updateProject = useCallback(
    (projectId: string, updates: Partial<Pick<Project, 'name' | 'colorIndex' | 'archived'>>) => {
      update((prev) => {
        const themeId = prev.colorTheme ?? DEFAULT_THEME;
        return {
          ...prev,
          projects: prev.projects.map((p) => {
            if (p.id !== projectId) return p;
            const merged = { ...p, ...updates };
            if (updates.colorIndex !== undefined) {
              merged.color = resolveColor(updates.colorIndex, themeId);
            }
            return merged;
          }),
        };
      });
    },
    [update],
  );

  const archiveProject = useCallback(
    (projectId: string) => {
      update((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === projectId ? { ...p, archived: true } : p,
        ),
        activeProjectFilter:
          prev.activeProjectFilter === projectId ? null : prev.activeProjectFilter,
      }));
    },
    [update],
  );

  const setProjectFirstMode = useCallback(
    (enabled: boolean) => {
      update((prev) => ({ ...prev, projectFirstMode: enabled }));
    },
    [update],
  );

  // ── Task CRUD ─────────────────────────────────────────────────
  const addTask = useCallback(
    (
      title: string,
      date: string | null,
      options?: {
        slot?: SlotCoord;
        projectId?: string | null;
        recurrence?: RecurrenceType;
        daysOfWeek?: number[];
        startDate?: string;
        scheduledStartTime?: string;
        scheduledEndTime?: string;
        defaultSlot?: SlotCoord;
      },
    ) => {
      const isRecurring = !!options?.recurrence;
      const task: Task = {
        id: `item_${nanoid()}`,
        type: 'task',
        title,
        projectId: options?.projectId ?? null,
        slot: isRecurring ? null : (options?.slot ?? null), // 반복 부모는 슬롯 없음
        deferCount: 0,
        continueCount: 0,
        completedAt: null,
        date: isRecurring ? null : (options?.slot ? date : null),
        createdAt: new Date().toISOString(),
        ...(isRecurring ? {
          recurrence: options!.recurrence,
          daysOfWeek: options!.daysOfWeek,
          startDate: options!.startDate ?? date ?? undefined,
          isRecurrenceActive: true,
          scheduledStartTime: options!.scheduledStartTime,
          scheduledEndTime: options!.scheduledEndTime,
          defaultSlot: options!.defaultSlot,
        } : {}),
      };
      update((prev) => {
        const newTasks = [...prev.tasks, task];
        // 반복 투두 생성 시 오늘 인스턴스 즉시 생성
        if (isRecurring && date && shouldCreateRecurringInstance(task, newTasks, date)) {
          newTasks.push(createRecurringInstance(task, date));
        }
        return {
          ...prev,
          tasks: newTasks,
          lastUsedProjectId: task.projectId ?? prev.lastUsedProjectId,
        };
      });
      trackTaskCreate(!!options?.slot, !!options?.projectId);
      return task;
    },
    [update],
  );

  const completeTask = useCallback(
    (taskId: string, timerSeconds?: number) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                completedAt: new Date().toISOString(),
                ...(timerSeconds && timerSeconds > 0 ? { timerSeconds } : {}),
              }
            : t,
        ),
      }));
      trackTaskComplete(timerSeconds ? Math.round(timerSeconds / 60) : 0);
    },
    [update],
  );

  const uncompleteTask = useCallback(
    (taskId: string) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, completedAt: null } : t,
        ),
      }));
    },
    [update],
  );

  /**
   * 미루기 취소 — 백로그로 간 복제본을 지우고 원본을 슬롯에 되살린다.
   * 복제본을 이미 완료했거나 또 미뤘으면 되돌리지 않는다 (false 반환).
   */
  const undeferTask = useCallback(
    (taskId: string): boolean => {
      const committed = stateRef.current.tasks;
      const original = committed.find((t) => t.id === taskId);
      if (!original?.isDeferred) return false;
      const clone = findDeferClone(committed, original);
      if (clone && (clone.completedAt || clone.isDeferred)) return false;
      update((p) => {
        const orig = p.tasks.find((t) => t.id === taskId);
        if (!orig?.isDeferred) return p;
        const c = findDeferClone(p.tasks, orig);
        if (c && (c.completedAt || c.isDeferred)) return p;
        return {
          ...p,
          tasks: p.tasks
            .filter((t) => t.id !== c?.id)
            .map((t) => (t.id === taskId ? { ...t, isDeferred: undefined } : t)),
        };
      });
      return true;
    },
    [update],
  );

  const deferTask = useCallback(
    (taskId: string) => {
      update((prev) => {
        const original = prev.tasks.find((t) => t.id === taskId);
        if (!original) return prev;
        
        const clone: Task = {
          ...original,
          id: `item_${nanoid()}`,
          slot: null,
          date: null,
          deferCount: original.deferCount + 1,
          origin: 'deferred' as const,
          deferredFromId: original.id,
          createdAt: new Date().toISOString(),
          isDeferred: undefined,
        };

        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === taskId
              ? { ...t, isDeferred: true }
              : t,
          ).concat(clone),
        };
      });
      trackDefer();
    },
    [update],
  );

  // 또하기: 원본 완료 처리 + 슬롯 잔류, 복제본을 새 슬롯에 배치 (lineageId로 계보 연결)
  // slot이 null이면 백로그로 보냄 (내일 배치 등)
  const continueTask = useCallback(
    (taskId: string, date: string, slot: SlotCoord | null) => {
      update((prev) => {
        const original = prev.tasks.find((t) => t.id === taskId);
        if (!original) return prev;
        const lineage = original.lineageId ?? original.id;
        const clone: Task = {
          ...original,
          id: `item_${nanoid()}`,
          // 체크리스트: 완료한 체크는 빼고 남은 것만 넘긴다 (원래 블록은 완료 기록으로 그대로 남음)
          title: removeCheckedLines(original.title),
          slot,
          date: slot ? date : null,
          completedAt: null,
          continueCount: Math.min((original.continueCount ?? 0) + 1, 9),
          origin: 'repeated' as const,
          lineageId: lineage,
          createdAt: new Date().toISOString(),
        };
        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === taskId
              ? { ...t, completedAt: t.completedAt ?? new Date().toISOString(), lineageId: lineage, origin: 'continued' as const }
              : t,
          ).concat(clone),
        };
      });
      trackRepeat();
    },
    [update],
  );

  const assignTaskSlot = useCallback(
    (taskId: string, coord: SlotCoord, date?: string) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, slot: coord, ...(date ? { date } : {}), isDeferred: undefined } : t,
        ),
      }));
      trackSlotFill(coord.period, coord.priority);
    },
    [update],
  );

  const removeTask = useCallback(
    (taskId: string) => {
      update((prev) => {
        const task = prev.tasks.find((t) => t.id === taskId);
        // 반복 인스턴스 삭제 시 부모의 skippedDates에 날짜 기록 → 좀비 재생성 방지
        if (task?.recurrenceParentId && task.date) {
          const parentId = task.recurrenceParentId;
          const skippedDate = task.date;
          return {
            ...prev,
            tasks: prev.tasks
              .filter((t) => t.id !== taskId)
              .map((t) =>
                t.id === parentId
                  ? { ...t, skippedDates: [...(t.skippedDates ?? []), skippedDate] }
                  : t
              ),
          };
        }
        return { ...prev, tasks: prev.tasks.filter((t) => t.id !== taskId) };
      });
    },
    [update],
  );

  /** 반복 부모 + 모든 인스턴스 일괄 삭제 */
  const removeTaskWithRecurrence = useCallback(
    (taskId: string) => {
      update((prev) => {
        const task = prev.tasks.find((t) => t.id === taskId);
        if (!task) return prev;
        // 부모 ID 결정: 인스턴스면 recurrenceParentId, 부모면 자기 자신
        const parentId = task.recurrenceParentId ?? task.id;
        return {
          ...prev,
          tasks: prev.tasks.filter(
            (t) => t.id !== parentId && t.recurrenceParentId !== parentId
          ),
        };
      });
    },
    [update],
  );

  const updateTaskTitle = useCallback(
    (taskId: string, title: string) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, title } : t,
        ),
      }));
    },
    [update],
  );

  /** '이번 주'에 담거나 뺀다. weekKey가 null이면 우선순위도 같이 비운다. */
  const setTaskWeek = useCallback(
    (taskId: string, weekKey: string | null, weekPriority?: WeekPriority) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                weekKey,
                weekPriority: weekKey
                  ? (weekPriority ?? t.weekPriority ?? 'normal')
                  : undefined,
              }
            : t,
        ),
      }));
    },
    [update],
  );

  /** 이번 주 항목의 요일 메모. null이면 '아무 때나' */
  const setTaskWeekDay = useCallback(
    (taskId: string, weekDay: number | null) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, weekDay: weekDay ?? undefined } : t,
        ),
      }));
    },
    [update],
  );

  /** 이번 주 항목의 우선순위만 변경 */
  const setTaskWeekPriority = useCallback(
    (taskId: string, weekPriority: WeekPriority) => {
      update((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId ? { ...t, weekPriority } : t,
        ),
      }));
    },
    [update],
  );

  /** 반복 부모 + 모든 인스턴스 제목 일괄 수정 */
  const updateTaskTitleWithRecurrence = useCallback(
    (taskId: string, title: string) => {
      update((prev) => {
        const task = prev.tasks.find((t) => t.id === taskId);
        if (!task) return prev;
        const parentId = task.recurrenceParentId ?? task.id;
        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === parentId || t.recurrenceParentId === parentId
              ? { ...t, title }
              : t,
          ),
        };
      });
    },
    [update],
  );

  // ── Routine CRUD ──────────────────────────────────────────────
  const addRoutine = useCallback(
    (routine: Omit<Routine, 'id' | 'type' | 'createdAt'>) => {
      const newRoutine: Routine = {
        ...routine,
        id: `rtn_${nanoid()}`,
        type: 'routine',
        createdAt: new Date().toISOString(),
      };
      update((prev) => ({ ...prev, routines: [...prev.routines, newRoutine] }));
      return newRoutine;
    },
    [update],
  );

  const updateRoutine = useCallback(
    (routineId: string, updates: Partial<Omit<Routine, 'id' | 'type' | 'createdAt'>>) => {
      update((prev) => ({
        ...prev,
        routines: prev.routines.map((r) =>
          r.id === routineId ? { ...r, ...updates } : r,
        ),
        // defaultSlot이 변경되면 미완료 인스턴스의 slot도 업데이트
        routineInstances: updates.defaultSlot
          ? prev.routineInstances.map((ri) =>
              ri.routineId === routineId && !ri.completedAt
                ? { ...ri, slot: updates.defaultSlot! }
                : ri,
            )
          : prev.routineInstances,
      }));
    },
    [update],
  );

  const toggleRoutineActive = useCallback(
    (routineId: string) => {
      update((prev) => ({
        ...prev,
        routines: prev.routines.map((r) =>
          r.id === routineId ? { ...r, isActive: !r.isActive } : r,
        ),
      }));
    },
    [update],
  );

  const removeRoutine = useCallback(
    (routineId: string) => {
      update((prev) => ({
        ...prev,
        routines: prev.routines.filter((r) => r.id !== routineId),
        routineInstances: prev.routineInstances.filter(
          (ri) => ri.routineId !== routineId,
        ),
      }));
    },
    [update],
  );

  // ── Habit CRUD ────────────────────────────────────────────────
  const addHabit = useCallback(
    (title: string) => {
      const habit: Habit = {
        id: `habit_${nanoid()}`,
        title,
        createdAt: new Date().toISOString(),
        completedDates: [],
      };
      update((prev) => ({
        ...prev,
        habits: [...(prev.habits || []), habit],
      }));
      return habit;
    },
    [update]
  );

  const removeHabit = useCallback(
    (habitId: string) => {
      update((prev) => ({
        ...prev,
        habits: (prev.habits || []).filter((h) => h.id !== habitId),
      }));
    },
    [update]
  );

  const updateHabitTitle = useCallback(
    (habitId: string, title: string) => {
      update((prev) => ({
        ...prev,
        habits: (prev.habits || []).map((h) =>
          h.id === habitId ? { ...h, title } : h
        ),
      }));
    },
    [update]
  );

  const toggleHabitDate = useCallback(
    (habitId: string, date: string) => {
      update((prev) => ({
        ...prev,
        habits: (prev.habits || []).map((h) => {
          if (h.id !== habitId) return h;
          const isCompleted = h.completedDates.includes(date);
          return {
            ...h,
            completedDates: isCompleted
              ? h.completedDates.filter((d) => d !== date)
              : [...h.completedDates, date].sort(),
          };
        }),
      }));
    },
    [update]
  );

  // ── RoutineInstance ───────────────────────────────────────────
  const completeRoutineInstance = useCallback(
    (instanceId: string) => {
      update((prev) => ({
        ...prev,
        routineInstances: prev.routineInstances.map((ri) =>
          ri.id === instanceId
            ? { ...ri, completedAt: new Date().toISOString() }
            : ri,
        ),
      }));
      trackRoutineComplete();
    },
    [update],
  );

  const uncompleteRoutineInstance = useCallback(
    (instanceId: string) => {
      update((prev) => ({
        ...prev,
        routineInstances: prev.routineInstances.map((ri) =>
          ri.id === instanceId ? { ...ri, completedAt: null } : ri,
        ),
      }));
    },
    [update],
  );

  const deferRoutineInstance = useCallback(
    (instanceId: string) => {
      update((prev) => {
        const original = prev.routineInstances.find((ri) => ri.id === instanceId);
        if (!original) return prev;

        const clone: RoutineInstance = {
          ...original,
          id: `ri_${nanoid()}`,
          slot: null,
          deferCount: original.deferCount + 1,
        };

        return {
          ...prev,
          routineInstances: prev.routineInstances.map((ri) =>
            ri.id === instanceId
              ? { ...ri, isDeferred: true }
              : ri,
          ).concat(clone),
        };
      });
    },
    [update],
  );

  // 진행중: 복사본 추가
  const continueRoutineInstance = useCallback(
    (instanceId: string) => {
      update((prev) => {
        const original = prev.routineInstances.find((ri) => ri.id === instanceId);
        if (!original) return prev;
        const copy: RoutineInstance = {
          ...original,
          id: `ri_${nanoid()}`,
          slot: null,
          deferCount: 0,
          completedAt: null,
        };
        return {
          ...prev,
          routineInstances: [...prev.routineInstances, copy],
        };
      });
    },
    [update],
  );

  const assignRoutineInstanceSlot = useCallback(
    (instanceId: string, coord: SlotCoord) => {
      update((prev) => ({
        ...prev,
        routineInstances: prev.routineInstances.map((ri) =>
          ri.id === instanceId ? { ...ri, slot: coord } : ri,
        ),
      }));
    },
    [update],
  );

  const removeRoutineInstance = useCallback(
    (instanceId: string) => {
      update((prev) => ({
        ...prev,
        routineInstances: prev.routineInstances.filter(
          (ri) => ri.id !== instanceId,
        ),
      }));
    },
    [update],
  );

  // ── Note CRUD ─────────────────────────────────────────────────
  const addNote = useCallback(
    (projectId: string, content: string) => {
      const note: Note = {
        id: `note_${nanoid()}`,
        projectId,
        content,
        createdAt: new Date().toISOString(),
      };
      update((prev) => ({
        ...prev,
        notes: [...(prev.notes ?? []), note],
      }));
      return note;
    },
    [update],
  );

  const removeNote = useCallback(
    (noteId: string) => {
      update((prev) => ({
        ...prev,
        notes: (prev.notes ?? []).filter((n) => n.id !== noteId),
      }));
    },
    [update],
  );

  const updateNoteContent = useCallback(
    (noteId: string, content: string) => {
      update((prev) => ({
        ...prev,
        notes: (prev.notes ?? []).map((n) =>
          n.id === noteId ? { ...n, content } : n,
        ),
      }));
    },
    [update],
  );

  // ── Batch update (rollover 등) ──────────────────────────────
  const batchUpdate = useCallback(
    (updater: (prev: AppState) => AppState) => {
      update(updater);
    },
    [update],
  );

  // ── Color Theme ───────────────────────────────────────────────
  const setColorTheme = useCallback(
    (themeId: string) => {
      update((prev) => {
        const next = { ...prev, colorTheme: themeId };
        return resolveProjectColors(next);
      });
    },
    [update],
  );

  // ── Goal (레거시) ──────────────────────────────────────────
  const completeGoal = useCallback(
    (date: string) => {
      update((prev) => {
        if ((prev.goalCompletedDates ?? []).includes(date)) return prev;
        return { ...prev, goalCompletedDates: [...(prev.goalCompletedDates ?? []), date] };
      });
    },
    [update],
  );

  // ── GoalTask CRUD ──────────────────────────────────────────
  const addGoalTask = useCallback(
    (title: string, goalPeriod: GoalPeriod, periodKey: string) => {
      const gt: GoalTask = {
        id: `goal_${nanoid()}`,
        title,
        goalPeriod,
        periodKey,
        completedAt: null,
        createdAt: new Date().toISOString(),
      };
      update((prev) => ({
        ...prev,
        goalTasks: [...(prev.goalTasks ?? []), gt],
      }));
      return gt;
    },
    [update],
  );

  const completeGoalTask = useCallback(
    (goalTaskId: string) => {
      update((prev) => ({
        ...prev,
        goalTasks: (prev.goalTasks ?? []).map((gt) =>
          gt.id === goalTaskId ? { ...gt, completedAt: new Date().toISOString() } : gt,
        ),
      }));
    },
    [update],
  );

  const uncompleteGoalTask = useCallback(
    (goalTaskId: string) => {
      update((prev) => ({
        ...prev,
        goalTasks: (prev.goalTasks ?? []).map((gt) =>
          gt.id === goalTaskId ? { ...gt, completedAt: null } : gt,
        ),
      }));
    },
    [update],
  );

  const updateGoalTaskTitle = useCallback(
    (goalTaskId: string, title: string) => {
      update((prev) => ({
        ...prev,
        goalTasks: (prev.goalTasks ?? []).map((gt) =>
          gt.id === goalTaskId ? { ...gt, title } : gt,
        ),
      }));
    },
    [update],
  );

  const removeGoalTask = useCallback(
    (goalTaskId: string) => {
      update((prev) => ({
        ...prev,
        goalTasks: (prev.goalTasks ?? []).filter((gt) => gt.id !== goalTaskId),
      }));
    },
    [update],
  );

  // ── Filter ────────────────────────────────────────────────────
  const setActiveProjectFilter = useCallback(
    (projectId: string | null) => {
      update((prev) => ({ ...prev, activeProjectFilter: projectId }));
    },
    [update],
  );

  // ── Retrospective ─────────────────────────────────────────────
  const upsertRetrospective = useCallback(
    (
      scope: RetroScope,
      scopeKey: string,
      content: string,
      energyLevel?: EnergyLevel,
      fields?: RetroFields,
    ) => {
      update((prev) => {
        const retros = prev.retrospectives ?? [];
        const existing = retros.find((r) => r.scope === scope && r.scopeKey === scopeKey);
        if (existing) {
          return {
            ...prev,
            retrospectives: retros.map((r) =>
              r.id === existing.id
                ? {
                    ...r,
                    content,
                    ...(energyLevel !== undefined && { energyLevel }),
                    ...(fields ?? {}),
                    updatedAt: new Date().toISOString(),
                  }
                : r,
            ),
          };
        }
        const newEntry: RetrospectiveEntry = {
          id: `retro_${nanoid()}`,
          scope,
          scopeKey,
          content,
          energyLevel,
          ...(fields ?? {}),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        return { ...prev, retrospectives: [...retros, newEntry] };
      });
      trackRetroSave(scope);
    },
    [update],
  );

  const removeRetrospective = useCallback(
    (retroId: string) => {
      update((prev) => ({
        ...prev,
        retrospectives: (prev.retrospectives ?? []).filter((r) => r.id !== retroId),
      }));
    },
    [update],
  );

  return {
    state,
    loading,
    error,
    // project
    addProject,
    removeProject,
    updateProject,
    archiveProject,
    setProjectFirstMode,
    // task
    addTask,
    undeferTask,
    completeTask,
    uncompleteTask,
    deferTask,
    continueTask,
    assignTaskSlot,
    removeTask,
    removeTaskWithRecurrence,
    updateTaskTitle,
    setTaskWeek,
    setTaskWeekPriority,
    setTaskWeekDay,
    updateTaskTitleWithRecurrence,
    // routine
    addRoutine,
    updateRoutine,
    toggleRoutineActive,
    removeRoutine,
    // routineInstance
    completeRoutineInstance,
    uncompleteRoutineInstance,
    deferRoutineInstance,
    continueRoutineInstance,
    assignRoutineInstanceSlot,
    removeRoutineInstance,
    // habit
    addHabit,
    removeHabit,
    updateHabitTitle,
    toggleHabitDate,
    // note
    addNote,
    removeNote,
    updateNoteContent,
    // goal
    completeGoal,
    // goalTask
    addGoalTask,
    completeGoalTask,
    uncompleteGoalTask,
    updateGoalTaskTitle,
    removeGoalTask,
    // retrospective
    upsertRetrospective,
    removeRetrospective,
    // sync
    sync: { status: syncStatus, lastSyncedAt, enabled: syncEnabled },
    syncNow,
    connectSync,
    disconnectSync,
    // misc
    batchUpdate,
    setActiveProjectFilter,
    setColorTheme,
  };
}

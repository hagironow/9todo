export type TimePeriod = 'morning' | 'afternoon' | 'evening';
export type Priority = 1 | 2 | 3;

export interface SlotCoord {
  period: TimePeriod;
  priority: Priority;
}

export type RecurrenceType = 'daily' | 'weekly' | 'biweekly' | 'monthly';

export interface Project {
  id: string;
  name: string;
  colorIndex: number;  // 0~7, 테마별 색상 인덱스
  color: string;       // resolved hex (런타임 전용, 저장 시 제외 가능)
  createdAt: string;
  archived?: boolean;
}

export interface ItemBase {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: string;
}

export interface Task extends ItemBase {
  type: 'task';
  slot: SlotCoord | null; // null = 백로그
  deferCount: number;
  completedAt: string | null;
  date: string | null; // "YYYY-MM-DD" — 슬롯 배치 시 날짜 지정, 백로그는 null
  origin?: 'deferred' | 'repeated' | 'continued' | string; // 미루기/또하기 복제/또하기 원본 완료
  timerSeconds?: number; // 완료 시점의 타이머 기록 (초)
  continueCount: number; // 진행하기 횟수
  lineageId?: string; // 또하기 계보 ID (같은 계보끼리 공유)
  // 반복 투두 필드 (선택)
  recurrence?: RecurrenceType;
  daysOfWeek?: number[]; // 0=일 ~ 6=토
  startDate?: string; // 반복 시작일 "YYYY-MM-DD"
  isRecurrenceActive?: boolean; // false면 반복 비활성화
  scheduledStartTime?: string; // "HH:mm"
  scheduledEndTime?: string; // "HH:mm"
  recurrenceParentId?: string; // 반복 원본 Task ID
  defaultSlot?: SlotCoord; // 반복 투두의 기본 슬롯
  skippedDates?: string[]; // "이 날만 삭제"한 날짜 목록
  isDeferred?: boolean; // 미루기 후 원본 자리에 남겨두기 위한 플래그
  deferredFromId?: string; // 미루기로 만들어진 복제본이면 원본 Task ID (미루기 취소용)
  weekKey?: string | null; // "YYYY-Www" — '이번 주'에 담긴 항목. 주가 지나면 자동으로 풀린다
  weekPriority?: WeekPriority; // 이번 주 안에서의 우선순위 (개수 상한은 두지 않는다)
  weekDay?: number; // 0(월) ~ 6(일). "이때 하려 했다"는 메모지 마감이 아니다 — 지나가도 연체가 아니라 위로 올라온다
}

export interface Routine extends ItemBase {
  type: 'routine';
  recurrence: RecurrenceType;
  daysOfWeek?: number[]; // 0=일 1=월 2=화 3=수 4=목 5=금 6=토 (JS Date.getDay())
  defaultSlot: SlotCoord;
  startDate: string;
  isActive: boolean;
  scheduledTime?: string; // "HH:mm" 형식 (예: "09:00")
}

export interface RoutineInstance {
  id: string;
  routineId: string;
  date: string;
  slot: SlotCoord | null; // null = 백로그
  deferCount: number;
  completedAt: string | null;
  isDeferred?: boolean; // 미루기 후 원본 자리에 남겨두기 위한 플래그
}

export interface Habit {
  id: string;
  title: string;
  createdAt: string;
  archived?: boolean;
  completedDates: string[]; // "YYYY-MM-DD"
}

export const UNCATEGORIZED_ID = '__uncategorized__';

export interface Note {
  id: string;
  projectId: string;
  content: string;
  createdAt: string;
}

export interface GoalCompass {
  identity: string;
  goals: {
    today: string;
    week: string;
    month: string;
    quarter: string;
    oneYear: string;
    fiveYear: string;
  };
  affirmation: string;
}

export type GoalPeriod = 'today' | 'week' | 'month';

export interface GoalTask {
  id: string;
  title: string;
  goalPeriod: GoalPeriod;
  periodKey: string;        // "YYYY-MM-DD" | "YYYY-Www" | "YYYY-MM"
  completedAt: string | null;
  createdAt: string;
  carriedFrom?: string;     // 이관된 원본 GoalTask ID
}

/** 이번 주 풀 안에서의 우선순위. 개수를 제한하지 않는 대신 이걸로 줄을 세운다. */
export type WeekPriority = 'urgent' | 'important' | 'normal';

export const WEEK_PRIORITIES: WeekPriority[] = ['urgent', 'important', 'normal'];

export type RetroScope = 'day' | 'week' | 'month';

export type EnergyLevel = 1 | 2 | 3 | 4 | 5;

/** 미루기/또하기 사유 — 고정 선택지. 자책 서술 대신 장애물 한 탭으로 담는다. */
export type RetroBlocker = 'forgot' | 'tired' | 'reward' | 'listless' | 'time';

/** 예전 선택지. 이미 저장된 기록을 읽기 위해서만 남겨둔다 — 새로 고를 수는 없다. */
export type LegacyRetroBlocker = 'focus' | 'waiting' | 'toobig' | 'condition';

/** 저장된 값을 읽을 때 쓰는 합집합 */
export type AnyRetroBlocker = RetroBlocker | LegacyRetroBlocker;

/**
 * 오늘 실제로 일어난 미루기/또하기 액션 한 건에 대한 기록.
 * 액션이 없으면 회고에 아무것도 뜨지 않는다 — 체크 없이 지나간 일은 묻지 않는다.
 */
export interface RetroActionNote {
  taskId: string; // 미루기/또하기로 생성된 태스크의 id
  reason?: AnyRetroBlocker | null;
  note?: string;
}

export interface RetrospectiveEntry {
  id: string;
  scope: RetroScope;
  scopeKey: string; // 'day': "YYYY-MM-DD", 'week': "YYYY-Www", 'month': "YYYY-MM"
  content: string;  // 사람이 읽는 형태. 일간은 아래 필드로부터 자동 합성된다.
  energyLevel?: EnergyLevel; // 1~5 에너지 레벨
  // ── 일간 템플릿 필드 (week/month는 content 자유 입력 유지) ──
  win?: string;       // 오늘의 한 건
  learned?: string;   // 알게 된 것
  nextFirst?: string; // 내일 첫 칸
  actionNotes?: RetroActionNote[]; // 오늘의 미루기/또하기 사유
  /** @deprecated actionNotes로 대체. 기존 데이터 호환용으로만 남김 */
  blocker?: AnyRetroBlocker | null;
  /** @deprecated actionNotes로 대체 */
  blockerNote?: string;
  legacy?: string;    // 템플릿 이전에 자유 서술로 쓴 기록 보존용
  createdAt: string;
  updatedAt: string;
}

/** 일간 회고 템플릿 필드의 부분 패치 (로컬 단독 사용 — 느슨하게 둔다) */
export type RetroFields = Partial<
  Pick<RetrospectiveEntry, 'win' | 'learned' | 'nextFirst' | 'actionNotes' | 'legacy'>
>;

export interface AppState {
  projects: Project[];
  tasks: Task[];
  routines: Routine[];
  routineInstances: RoutineInstance[];
  habits: Habit[];
  notes: Note[];
  goalCompass: GoalCompass;
  goalCompletedDates: string[]; // (레거시) 오늘 목표 완료한 날짜 목록
  goalTasks: GoalTask[];        // 오늘/이번주/이번달 목표 태스크
  lastUsedProjectId: string | null;
  activeProjectFilter: string | null;
  projectFirstMode: boolean;
  colorTheme: string; // 'vivid' | 'pastel' | ...
  retrospectives: RetrospectiveEntry[];
  goalTodayDate?: string; // (레거시) 오늘 목표가 작성된 날짜 (리셋 판단용)
}

// 화면에서 사용하는 통합 타입 (Task로 통합)
export type ScheduledItem = Task;

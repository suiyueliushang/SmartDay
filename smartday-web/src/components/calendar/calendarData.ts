// 日历数据辅助：展开事件、任务上日历、分类可见性、优先级颜色
import { useStore } from "@/store/store";
import { CalendarEvent, Task, Priority } from "@/types";
import { eventOccurrencesInRange } from "@/lib/recurrence";
import { parseDate, parseDateTime, fmtDate, fmtDateTime, startOfDay } from "@/lib/date";

export const PRIORITY_COLORS: Record<Priority, string> = {
  high: "#e03131",
  medium: "#f97316",
  low: "#4f6ef7",
  none: "#94a3b8",
};
export const PRIORITY_NAMES: Record<Priority, string> = {
  high: "最高",
  medium: "高",
  low: "中",
  none: "低",
};

export function useCalendarRange(start: Date, end: Date) {
  const events = useStore((s) => s.events);
  const tasks = useStore((s) => s.tasks);
  const categories = useStore((s) => s.categories);
  const showTasks = useStore((s) => s.settings.calendar.showTasksInCalendar);

  const visibleCategoryIds = new Set(categories.filter((c) => c.visible).map((c) => c.id));

  const expanded: CalendarEvent[] = [];
  for (const ev of events) {
    if (!visibleCategoryIds.has(ev.categoryId)) continue;
    expanded.push(...eventOccurrencesInRange(ev, start, end));
  }
  expanded.sort((a, b) => a.start.localeCompare(b.start));

  const dueTasks = showTasks
    ? tasks
        .filter((t) => !t.completed && !!t.dueDate)
        .filter((t) => {
          if (!t.dueDate) return false;
          const d = parseDate(t.dueDate);
          return d < end && d >= start;
        })
        .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""))
    : [];

  return { expanded, dueTasks, categories, visibleCategoryIds };
}

/** 某一天的事件（含任务） */
export function useDayItems(dateStr: string) {
  const dayStart = parseDate(dateStr);
  const dayEnd = new Date(dayStart.getTime() + 86400000);
  const { expanded, dueTasks } = useCalendarRange(dayStart, dayEnd);
  return { events: expanded, tasks: dueTasks };
}

export function eventColor(ev: CalendarEvent, categories: ReturnType<typeof useStore.getState>["categories"]): string {
  if (ev.color) return ev.color;
  return categories.find((c) => c.id === ev.categoryId)?.color ?? "#4f6ef7";
}

/** 事件在「某一天」里的片段（跨天事件会在它覆盖的每一天各产生一段） */
export interface EventSegment extends CalendarEvent {
  /** 片段在当天内的起始分钟（0..1440） */
  segStartMin: number;
  /** 片段在当天内的结束分钟（0..1440，1440 表示当天 24:00） */
  segEndMin: number;
  /** 片段从 00:00 开始 → 承接前一天 */
  contStart: boolean;
  /** 片段到 24:00 结束 → 继续到后一天 */
  contEnd: boolean;
  /** 原始事件的真实开始（拖拽 / 调时长时用，避免被片段裁剪后的时间污染） */
  srcStart: string;
  /** 原始事件的真实结束 */
  srcEnd: string;
}

/**
 * 按「天」切分事件。
 *
 * 跨天事件（例：12-06 17:25 → 12-07 09:00）必须切成
 *   12-06 17:25~24:00（contEnd=true）
 *   12-07 00:00~09:00（contStart=true）
 * 两段，否则时间轴只能拿到「时分」，无法画出完整时长。
 */
export function segmentEventsByDay(events: CalendarEvent[], days: Date[]): Map<string, EventSegment[]> {
  const m = new Map<string, EventSegment[]>();
  for (const d of days) m.set(fmtDate(d), []);

  for (const ev of events) {
    const s = parseDateTime(ev.start);
    const e = parseDateTime(ev.end);
    if (!(e.getTime() > s.getTime())) continue; // 零长度 / 非法区间

    for (const d of days) {
      const key = fmtDate(d);
      const list = m.get(key);
      if (!list) continue;

      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const dayEnd = new Date(dayStart.getTime() + 86400000);
      const from = Math.max(s.getTime(), dayStart.getTime());
      const to = Math.min(e.getTime(), dayEnd.getTime());
      if (to <= from) continue; // 当天无交集

      list.push({
        ...ev,
        start: fmtDateTime(new Date(from)),
        end: fmtDateTime(new Date(to)),
        segStartMin: Math.round((from - dayStart.getTime()) / 60000),
        segEndMin: Math.round((to - dayStart.getTime()) / 60000),
        contStart: from > s.getTime(),
        contEnd: to < e.getTime(),
        srcStart: ev.start,
        srcEnd: ev.end,
      });
    }
  }

  for (const list of m.values()) {
    list.sort((a, b) => a.segStartMin - b.segStartMin || b.segEndMin - a.segEndMin);
  }
  return m;
}

export function taskColor(t: Task): string {
  return PRIORITY_COLORS[t.priority];
}

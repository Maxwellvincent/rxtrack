import { ChartLine, CalendarDays, Library, Target, ClipboardCheck, LayoutGrid } from "lucide-react";
const ICONS = { progress: ChartLine, today: CalendarDays, lectures: Library, objectives: Target, exam: ClipboardCheck, more: LayoutGrid };
const TABS = [
  { id: "today", label: "Today" },
  { id: "lectures", label: "Lectures" },
  { id: "objectives", label: "Practice" },
  { id: "exam", label: "Exams" },
  { id: "progress", label: "Progress" },
  { id: "more", label: "More" },
];

const previews = {
  today: () => import("./features/today/Today.jsx"),
  objectives: () => import("./features/objectives/ObjectivesContainer.jsx"),
  exam: () => import("./features/exam/ExamContainer.jsx"),
};
previews.progress = previews.today;
function prepare(id) {
  if (!navigator.connection?.saveData) previews[id]?.().catch(() => {});
}

export function TabBar({ active, onChange }) {
  return (
    <nav aria-label="Study workspace" className="desk-tabs shell-chrome">
      {TABS.map((t) => {
        const Icon = ICONS[t.id];
        return (
        <button
          key={t.id}
          onPointerEnter={() => prepare(t.id)}
          onFocus={() => prepare(t.id)}
          onClick={() => onChange(t.id)}
          aria-current={active === t.id ? "page" : undefined}
          className="desk-tab"
        >
          <Icon size={18} aria-hidden="true" /><span>{t.label}</span>
        </button>
      ); })}
    </nav>
  );
}

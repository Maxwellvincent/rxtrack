import { ERROR_REASONS, missReasonList } from "./questionReading.js";
import { recordReflection } from "../../../stores/learnerEvidence.js";

/**
 * Miss reasons for one question. Several can apply; each toggle is recorded
 * (adding counts it, removing takes it back). `suggested` reasons are marked ◇
 * until confirmed — a suggestion is never recorded on its own.
 */
export function MissReasonPicker({ userId, questionKey, value, onChange, suggested = [] }) {
  const selected = missReasonList(value);
  const toggle = id => {
    const on = selected.includes(id);
    recordReflection(userId, on ? null : id, on ? id : null, questionKey);
    onChange(on ? selected.filter(x => x !== id) : [...selected, id]);
  };
  const hints = suggested.filter(id => !selected.includes(id));
  return <div className="rounded-lg border border-border bg-panel p-2.5">
    <div className="mb-2 font-mono text-[12px] font-bold text-text-2">What caused this miss? <span className="font-normal text-text-3">pick all that apply</span></div>
    {hints.length > 0 && <p className="mb-2 text-[12px] text-text-2">◇ Suggested: {hints.map(id => ERROR_REASONS.find(([x]) => x === id)?.[1]).join(", ")}</p>}
    <div className="flex flex-wrap gap-1.5">
      {ERROR_REASONS.map(([id, label]) => {
        const on = selected.includes(id), hinted = hints.includes(id);
        return <button key={id} type="button" aria-pressed={on} onClick={() => toggle(id)}
          className={`rounded border px-2 py-1 text-[12px] ${on ? "border-accent font-semibold text-text-1" : hinted ? "border-dashed border-accent text-text-2" : "border-border text-text-3 hover:text-text-1"}`}>
          {on ? "✓ " : hinted ? "◇ " : ""}{label}
        </button>;
      })}
    </div>
  </div>;
}

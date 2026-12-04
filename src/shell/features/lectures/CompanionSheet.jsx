import { useEffect, useId, useRef } from "react";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A focused modal sheet for the Lecture Companion. Escape, the ✕ button or a
 * click on the backdrop closes it; Tab stays inside it; focus goes back to
 * whatever opened it.
 */
export function CompanionSheet({ title, onClose, children }) {
  const panel = useRef(null);
  const closeRef = useRef(onClose);
  const titleId = useId();
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const opener = typeof document !== "undefined" ? document.activeElement : null;
    const node = panel.current;
    node?.focus();
    const onKey = event => {
      if (event.key === "Escape") { event.preventDefault(); closeRef.current?.(); return; }
      if (event.key !== "Tab" || !node) return;
      const items = [...node.querySelectorAll(FOCUSABLE)].filter(el => !el.closest("[hidden]"));
      if (!items.length) { event.preventDefault(); node.focus(); return; }
      const first = items[0], last = items[items.length - 1], active = document.activeElement;
      if (event.shiftKey && (active === first || active === node)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
    };
  }, []);
  return <div role="presentation" className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
    onMouseDown={e => { if (e.target === e.currentTarget) onClose?.(); }}>
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
      className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border border-border bg-panel shadow-xl outline-none">
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
        <h2 id={titleId} className="min-w-0 truncate text-base font-semibold text-text-1">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded border border-border px-2 py-1 text-sm text-text-2 hover:border-accent">✕ Close</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </div>
  </div>;
}

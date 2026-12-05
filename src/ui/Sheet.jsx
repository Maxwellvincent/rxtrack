import { useEffect, useRef } from "react";

/**
 * Side sheet for setup and secondary tasks (sources, custom sets, editing).
 * Keeps the page itself to the main task; Escape or the backdrop closes it.
 */
export function Sheet({ open, title, onClose, children, width = "max-w-xl" }) {
  const panel = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    panel.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex justify-end">
    <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
    <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
      className={`relative flex h-full w-full ${width} flex-col overflow-hidden border-l border-border bg-bg-elevated shadow-xl outline-none`}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
        <h2 className="text-base font-semibold text-text-1">{title}</h2>
        <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-sm text-text-2 hover:bg-panel" aria-label={`Close ${title}`}>✕</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </div>
  </div>;
}

/** "‹ Back · Section / Item" header for drill-in views. */
export function DrillHeader({ back, onBack, title, meta, actions }) {
  return <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
    <div className="min-w-0">
      <button type="button" onClick={onBack} className="text-sm text-text-2 hover:text-text-1">‹ {back}</button>
      <h3 className="mt-0.5 truncate text-xl font-semibold text-text-1">{title}</h3>
      {meta && <p className="text-sm text-text-2">{meta}</p>}
    </div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </div>;
}

import { useState } from "react";
import * as termsStore from "../stores/terms.js";
import { renameBlockInTerms } from "./logic/renameBlock.js";

/** Rename one block. Its id, lectures, banks and practice history stay as they are. */
export function RenameBlockDialog({ userId, blockId, currentName = "", onClose, onRenamed, deps = {} }) {
  const terms = deps.terms || termsStore;
  const [name, setName] = useState(currentName), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const save = async event => {
    event.preventDefault(); setError(""); setBusy(true);
    try {
      const next = renameBlockInTerms(terms.read(userId) || [], blockId, name);
      await terms.writeAwait(userId, next);
      onRenamed?.(name.replace(/\s+/g, " ").trim());
    } catch (e) { setError(e?.message || String(e)); setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}>
      <form onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="rename-block-title" className="w-full max-w-md rounded-lg border border-border bg-panel p-5 shadow-xl">
        <h2 id="rename-block-title" className="text-lg font-semibold text-text-1">Rename block</h2>
        <p className="mt-1 text-sm text-text-3">Only the name changes. Lectures, question banks, reports and practice history stay with the block.</p>
        <label className="mt-4 block text-xs text-text-2">Block name
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} disabled={busy} aria-label="Block name" maxLength={60} className="mt-1 w-full rounded border border-border bg-bg px-3 py-2 text-sm text-text-1" />
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-bad">✕ {error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="rounded border border-border px-3 py-2 text-sm">Cancel</button>
          <button type="submit" disabled={busy || !name.trim() || name.trim() === currentName} className="rounded bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Saving…" : "Save name"}</button>
        </div>
      </form>
    </div>
  );
}

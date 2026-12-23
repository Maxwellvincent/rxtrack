import { useState } from "react";
import * as termsStore from "../stores/terms.js";
import { addBlockToTerms } from "./logic/addBlock.js";

const NEW_TERM = "";
const FIELD = "mt-1 w-full rounded border border-border bg-bg px-3 py-2 text-sm text-text-1";

/** Create an empty block, in a term that exists or a new one. */
export function AddBlockDialog({ userId, onClose, onAdded, deps = {} }) {
  const terms = deps.terms || termsStore;
  const [existing] = useState(() => terms.read(userId) || []);
  const [termId, setTermId] = useState(NEW_TERM), [termName, setTermName] = useState(""), [blockName, setBlockName] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const save = async event => {
    event.preventDefault(); setError(""); setBusy(true);
    try {
      // The save replaces the whole term list, so never build it from a list that hasn't loaded.
      if (terms.isHydrated && !terms.isHydrated(userId)) throw new Error("Your terms are still loading. Try again in a moment.");
      const next = addBlockToTerms(terms.read(userId), { termId: termId || null, termName, blockName });
      await terms.writeAwait(userId, next.terms);
      onAdded?.(next.blockId);
    } catch (e) { setError(e?.message || String(e)); setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}>
      <form onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="add-block-title" className="w-full max-w-md rounded-lg border border-border bg-panel p-5 shadow-xl">
        <h2 id="add-block-title" className="text-lg font-semibold text-text-1">New term or block</h2>
        <p className="mt-1 text-sm text-text-3">Starts empty. Add lectures to it from the ⋯ menu.</p>
        {existing.length > 0 && <label className="mt-4 block text-xs text-text-2">Term
          <select value={termId} onChange={(e) => setTermId(e.target.value)} disabled={busy} aria-label="Term" className={FIELD}>
            <option value={NEW_TERM}>＋ New term</option>
            {existing.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>}
        {termId === NEW_TERM && <label className="mt-3 block text-xs text-text-2">Term name
          <input autoFocus value={termName} onChange={(e) => setTermName(e.target.value)} disabled={busy} aria-label="Term name" placeholder="Term 3" maxLength={60} className={FIELD} />
        </label>}
        <label className="mt-3 block text-xs text-text-2">Block name
          <input value={blockName} onChange={(e) => setBlockName(e.target.value)} disabled={busy} aria-label="Block name" placeholder="BPM 3" maxLength={60} className={FIELD} />
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-bad">✕ {error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="rounded border border-border px-3 py-2 text-sm">Cancel</button>
          <button type="submit" disabled={busy || !blockName.trim() || (termId === NEW_TERM && !termName.trim())} className="rounded bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Saving…" : "Create"}</button>
        </div>
      </form>
    </div>
  );
}

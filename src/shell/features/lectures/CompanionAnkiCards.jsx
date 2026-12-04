import { useMemo, useState } from "react";
import { callAIJSON } from "../../../aiClient.js";
import * as anki from "../../../ankiConnect.js";
import { useStoreResource } from "../../hooks/useStoreResource.js";
import * as ankiTagsStore from "../../../stores/ankiObjectiveTags.js";
import { ankiSearchFor } from "../../../engine/ankiSearch.js";
import { unitText } from "../../../engine/lectureCompanion.js";
import { CARD_SYSTEM, cardPrompt, normalizeCards, weaknessTargets, isDuplicate, cardTags, companionDeck, ankiNotes, ankiImportText } from "../../../engine/companionAnki.js";
import { downloadText } from "../../../downloadFile.js";

const KIND_LABEL = { "wrong claim": "wrong claims", "missed fact": "missed facts", "incomplete mechanism": "incomplete mechanisms", "recurring wrong association": "recurring wrong associations", "missed question": "missed questions" };
const clozeHtml = text => String(text).split(/(\{\{c1::[^}]+\}\})/).map((part, i) => part.startsWith("{{c1::")
  ? <mark key={i} className="rounded bg-accent/15 px-0.5 font-semibold text-text-1">[{part.slice(6, -2).split("::")[0]}]</mark> : <span key={i}>{part}</span>);

/**
 * Targeted Anki cards from this lecture's identified weak spots. Nothing is
 * written to Anki until Louis reviews the preview and presses Add; otherwise
 * the cards download as an Anki import file.
 */
export function CompanionAnkiCards({ userId, lectureTitle, units, progress, objectives, evidence, misconceptions, pages, added = [], onAdded, ai = callAIJSON, ankiClient = anki }) {
  const tags = useStoreResource(ankiTagsStore, userId);
  const targets = useMemo(() => weaknessTargets({ units, progress, objectives, evidence, misconceptions }), [units, progress, objectives, evidence, misconceptions]);
  const counts = targets.reduce((m, t) => ({ ...m, [t.kind]: (m[t.kind] || 0) + 1 }), {});
  const [cards, setCards] = useState(null);
  const [picked, setPicked] = useState({});
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [ankiState, setAnkiState] = useState(null); // { reachable, deck, checked }
  const [busy, setBusy] = useState(false);
  const ctx = { lectureTitle, objectives, units, tagMap: tags.data, deck: ankiState?.deck || companionDeck([], lectureTitle) };

  const generate = async () => {
    setBusy(true); setError(""); setStatus("◐ Writing cards for your weak spots…");
    try {
      const unitIds = new Set(targets.map(t => t.unitId).filter(Boolean));
      const unitTexts = units.filter(u => unitIds.has(u.id)).map(u => ({ unit: u.title, slides: `${u.start}-${u.end}`, text: unitText(u, pages, Math.floor(16000 / Math.max(1, unitIds.size))) }));
      const raw = await ai(CARD_SYSTEM, cardPrompt({ title: lectureTitle, targets, unitTexts }), {}, 4000, undefined, 0.3, { throwOnError: true, timeoutMs: 120000, bridgePurpose: "lecture-questions" });
      let made = normalizeCards(raw, targets);
      if (!made.length) throw new Error("No usable cards came back. Try again.");
      setStatus("◐ Checking your Anki collection for duplicates…");
      let state = { reachable: false, deck: companionDeck([], lectureTitle), checked: false };
      let existing = [...added];
      try {
        await ankiClient.ping();
        const decks = await ankiClient.getDeckNames();
        state = { reachable: true, deck: companionDeck(decks, lectureTitle), checked: true };
        const query = [ankiSearchFor(objectives, tags.data).query, `"deck:${state.deck.replace(/"/g, '\\"')}"`].filter(Boolean).join(" OR ");
        const ids = await ankiClient.invoke("findNotes", { query });
        const notes = await ankiClient.notesInfo((ids || []).slice(0, 2000));
        existing = [...existing, ...notes.map(n => n.fields?.Text?.value || Object.values(n.fields || {})[0]?.value || "")];
      } catch { /* Anki closed or this site not allowed: download instead */ }
      made = made.map(c => ({ ...c, duplicate: isDuplicate(c.text, existing) }));
      setAnkiState(state);
      setCards(made);
      setPicked(Object.fromEntries(made.map(c => [c.id, !c.duplicate])));
      setStatus("");
    } catch (e) { setError(e?.message || "Could not write cards."); setStatus(""); }
    finally { setBusy(false); }
  };
  const chosen = (cards || []).filter(c => picked[c.id]);
  const addToAnki = async () => {
    setBusy(true); setError("");
    try {
      await ankiClient.invoke("createDeck", { deck: ctx.deck });
      const result = await ankiClient.invoke("addNotes", { notes: ankiNotes(chosen, ctx) });
      const ok = chosen.filter((_, i) => result?.[i] != null);
      await onAdded?.(ok.map(c => c.text));
      setStatus(`✓ Added ${ok.length} card${ok.length === 1 ? "" : "s"} to ${ctx.deck}${ok.length < chosen.length ? ` · ${chosen.length - ok.length} skipped as duplicates by Anki` : ""}.`);
      setCards(null);
    } catch (e) { setError(`${e?.message || "Could not add the cards."} Download the import file instead.`); }
    finally { setBusy(false); }
  };
  const download = () => {
    downloadText(`${lectureTitle.replace(/[^\w\- ]+/g, "")} - Companion cards.txt`, ankiImportText(chosen, ctx));
    setStatus(`✓ Downloaded ${chosen.length} cards. In Anki: File → Import, pick the file; note type and deck are set in it.`);
  };

  return <div className="rounded-xl border border-border bg-panel p-4 text-sm">
    <h3 className="text-base font-semibold text-text-1">Targeted Anki cards</h3>
    <p className="mt-1 text-xs text-text-3">Made only from your weak spots in this lecture, in the atomic Proper Learning style (AnKingOverhaul, one fact per blank). Tagged by lecture, objective, unit, error code and priority. Nothing goes into Anki until you review and press Add.</p>
    {!targets.length ? <p className="mt-2 text-text-2">○ No weak spots yet. Rebuild a unit from memory or answer questions first; misses and gaps become cards.</p>
      : <p className="mt-2 text-text-2">Weak spots: {Object.entries(counts).map(([k, n]) => `${n} ${n === 1 ? k : KIND_LABEL[k]}`).join(" · ")}</p>}
    {!cards && targets.length > 0 && <button type="button" disabled={busy} onClick={generate} className="mt-2 rounded bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">🃏 Write cards for {targets.length} weak spot{targets.length === 1 ? "" : "s"}</button>}
    {status && <p role="status" className="mt-2 text-text-2">{status}</p>}
    {error && <p role="alert" className="mt-2 text-text-2">✕ {error}</p>}
    {cards && <>
      <p className="mt-2 text-xs text-text-3">{ankiState?.reachable ? `✓ Anki connected · deck ${ctx.deck}` : "⚠ Anki not reachable from this page (closed, or this site isn't in AnkiConnect's webCorsOriginList), so duplicates were checked only against cards added from here. Download the import file instead."}</p>
      <ol className="mt-2 divide-y divide-border rounded-lg border border-border">{cards.map(c => <li key={c.id} className="flex gap-2 px-3 py-2">
        <input type="checkbox" aria-label={`Keep card: ${c.text}`} checked={!!picked[c.id]} onChange={e => setPicked(p => ({ ...p, [c.id]: e.target.checked }))} className="mt-1" />
        <div className="min-w-0 flex-1">
          <div className="text-text-1">{clozeHtml(c.text)}</div>
          {c.extra && <div className="text-xs text-text-2">{c.extra}</div>}
          <div className="mt-0.5 text-[11px] text-text-3">{c.duplicate ? "⧉ already in your Anki · unchecked · " : ""}{c.priority === "high" ? "⚠ high" : "◐ medium"} · {c.code} · {cardTags(c, ctx).filter(t => !["PL_Atomic", "PL_Companion"].includes(t)).join(" ")}</div>
        </div>
      </li>)}</ol>
      <div className="mt-2 flex flex-wrap gap-2">
        {ankiState?.reachable && <button type="button" disabled={busy || !chosen.length} onClick={addToAnki} className="rounded bg-accent px-3 py-1.5 font-semibold text-white disabled:opacity-50">✓ Add {chosen.length} card{chosen.length === 1 ? "" : "s"} to Anki</button>}
        <button type="button" disabled={!chosen.length} onClick={download} className="rounded border border-border px-3 py-1.5 disabled:opacity-50">⬇ Download {chosen.length} for Anki import</button>
        <button type="button" disabled={busy} onClick={() => setCards(null)} className="rounded border border-border px-3 py-1.5">Discard</button>
      </div>
    </>}
  </div>;
}

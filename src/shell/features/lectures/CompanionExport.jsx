import { useState } from "react";
import { zipSync, strToU8 } from "fflate";
import { vaultPaths, gapTasks, lectureMarkdown } from "../../../engine/companionExport.js";
import { weaknessTargets } from "../../../engine/companionAnki.js";
import { lectureReflections } from "../../../engine/lectureMastery.js";
import { ERROR_REASON_LABEL } from "../exam/questionReading.js";
import { downloadBytes, downloadText } from "../../../downloadFile.js";

const REST_KEY = "rxt-obsidian-rest-v1";
const APPROVED_KEY = "rxt-obsidian-write-approved-v1";
const readLocal = (k, fallback) => { try { return JSON.parse(globalThis.localStorage?.getItem(k) || "null") ?? fallback; } catch { return fallback; } };
const writeLocal = (k, v) => { try { globalThis.localStorage?.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };
const vaultUrl = (base, path) => `${String(base).replace(/\/+$/, "")}/vault/${path.split("/").map(encodeURIComponent).join("/")}`;

/** Build every file the export writes (pure; used by the panel and tests). */
export function buildCompanionExport(input) {
  const now = input.now ?? Date.now();
  const paths = vaultPaths(input);
  const targets = weaknessTargets(input);
  const reflections = lectureReflections(input.evidence || {}, input.objectives || []);
  const tasks = gapTasks(targets, { paths, units: input.units, lectureId: input.lecture?.id, title: input.title, now });
  const note = lectureMarkdown({ ...input, paths, targets, reflections, reasonLabels: ERROR_REASON_LABEL, tasks, now });
  return { paths, note, tasks, files: [{ path: paths.notePath, body: note }, ...tasks.map(t => ({ path: t.path, body: t.body }))] };
}

/**
 * Obsidian / TaskNotes export: download (zip mirroring the vault folders, or
 * the lecture note alone) or write straight into the vault through the
 * Obsidian Local REST API. The first direct write asks for approval; existing
 * task files are never overwritten (TaskNotes status edits stay).
 */
export function CompanionExport(props) {
  const folderKey = `rxt-obsidian-folders-v1:${props.blockName || "x"}`;
  const [folders, setFolders] = useState(() => readLocal(folderKey, { termName: props.termName || "", blockName: props.blockName || "" }));
  const saveFolders = next => { setFolders(next); writeLocal(folderKey, next); };
  const input = { ...props, termName: folders.termName || props.termName, blockName: folders.blockName || props.blockName };
  const { files, paths, tasks } = buildCompanionExport(input);
  const { fetchImpl = globalThis.fetch } = props;
  const [rest, setRest] = useState(() => readLocal(REST_KEY, { url: "https://127.0.0.1:27124", key: "" }));
  const [approved, setApproved] = useState(() => readLocal(APPROVED_KEY, false));
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const zip = () => {
    const bytes = zipSync(Object.fromEntries(files.map(f => [f.path, strToU8(f.body)])));
    downloadBytes(`${paths.noteName}.zip`, bytes, "application/zip");
    setStatus(`✓ Downloaded ${files.length} files. Unzip into the root of the Medical Journey vault; the folders match. If it asks about existing task files, keep yours.`);
  };
  const write = async () => {
    setBusy(true); setStatus("◐ Writing to the vault…");
    const headers = { Authorization: `Bearer ${rest.key}` };
    let wrote = 0, kept = 0;
    try {
      for (const f of files) {
        const isTask = f.path.startsWith(paths.taskFolder);
        if (isTask) {
          const head = await fetchImpl(vaultUrl(rest.url, f.path), { method: "GET", headers });
          if (head.ok) { kept++; continue; }
        }
        const res = await fetchImpl(vaultUrl(rest.url, f.path), { method: "PUT", headers: { ...headers, "Content-Type": "text/markdown" }, body: f.body });
        if (!res.ok) throw new Error(`Obsidian returned ${res.status} for ${f.path}`);
        wrote++;
      }
      setStatus(`✓ Wrote ${wrote} file${wrote === 1 ? "" : "s"} to the vault${kept ? ` · kept ${kept} existing task${kept === 1 ? "" : "s"} as they are` : ""}.`);
    } catch (e) {
      setStatus(`✕ ${e?.message?.startsWith("Obsidian") ? e.message : "Couldn't reach the Obsidian Local REST API"} (wrote ${wrote}). Check Obsidian is open with the Local REST API plugin on, the URL and key are right, and this browser trusts its certificate (open the URL once and accept it). Or download the zip.`);
    } finally { setBusy(false); }
  };
  const saveRest = next => { setRest(next); writeLocal(REST_KEY, next); };

  return <div className="rounded-xl border border-border bg-panel p-4 text-sm">
    <h3 className="text-base font-semibold text-text-1">Export to Obsidian</h3>
    <p className="mt-1 text-xs text-text-3">A “(C)” lecture note beside its Objective Map (progress, verified unit summaries, gaps, misconceptions, reasoning errors, objective coverage) and one TaskNotes task per open gap, linked back to the lecture and unit.</p>
    <div className="mt-2 flex flex-wrap gap-3 text-xs">
      <label>Term folder <input aria-label="Vault term folder" value={folders.termName} placeholder="Term 2" onChange={e => saveFolders({ ...folders, termName: e.target.value })} className="ml-1 w-24 rounded border border-border bg-bg px-1" /></label>
      <label>Module folder <input aria-label="Vault module folder" value={folders.blockName} placeholder="NB 3" onChange={e => saveFolders({ ...folders, blockName: e.target.value })} className="ml-1 w-24 rounded border border-border bg-bg px-1" /></label>
      {!input.termName && <span>⚠ Set the term folder (e.g. Term 2) so the note lands beside its Objective Map.</span>}
    </div>
    <ul className="mt-2 space-y-0.5 text-xs text-text-2">
      <li>📄 {paths.notePath}</li>
      <li>☑ {tasks.length} task{tasks.length === 1 ? "" : "s"} in {paths.taskFolder}/</li>
    </ul>
    <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" onClick={zip} className="rounded bg-accent px-3 py-1.5 font-semibold text-white">⬇ Download for Obsidian (.zip)</button>
      <button type="button" onClick={() => { downloadText(`${paths.noteName}.md`, files[0].body, "text/markdown"); setStatus("✓ Downloaded the lecture note."); }} className="rounded border border-border px-3 py-1.5">⬇ Lecture note only (.md)</button>
    </div>
    <details className="mt-3">
      <summary className="cursor-pointer text-xs font-semibold text-text-2">Write straight into the vault (Obsidian Local REST API)</summary>
      <div className="mt-2 flex flex-col gap-2 text-xs">
        <label>API URL <input aria-label="Obsidian REST URL" value={rest.url} onChange={e => saveRest({ ...rest, url: e.target.value })} className="ml-1 w-64 rounded border border-border bg-bg px-1" /></label>
        <label>API key <input aria-label="Obsidian REST API key" type="password" value={rest.key} onChange={e => saveRest({ ...rest, key: e.target.value })} className="ml-1 w-64 rounded border border-border bg-bg px-1" /> <span className="text-text-3">(kept on this device only)</span></label>
        {!confirming && <button type="button" disabled={busy || !rest.key} onClick={() => (approved ? write() : setConfirming(true))} className="w-fit rounded border border-accent px-3 py-1 font-semibold text-accent disabled:opacity-50">✎ Write {files.length} files to the vault</button>}
        {confirming && <div role="alertdialog" aria-label="Approve vault write" className="rounded border border-border p-2">
          <p className="font-semibold">⚠ First write into your vault. These files will be created or replaced:</p>
          <ul className="my-1 max-h-40 list-disc overflow-auto pl-4">{files.map(f => <li key={f.path}>{f.path}</li>)}</ul>
          <p className="text-text-3">Only “(C)” files. Task files that already exist are left alone.</p>
          <div className="mt-1 flex gap-2">
            <button type="button" onClick={() => { setApproved(true); writeLocal(APPROVED_KEY, true); setConfirming(false); void write(); }} className="rounded bg-accent px-3 py-1 font-semibold text-white">✓ Yes, write them</button>
            <button type="button" onClick={() => setConfirming(false)} className="rounded border border-border px-3 py-1">Cancel</button>
          </div>
        </div>}
      </div>
    </details>
    {status && <p role="status" className="mt-2 text-text-2">{status}</p>}
  </div>;
}

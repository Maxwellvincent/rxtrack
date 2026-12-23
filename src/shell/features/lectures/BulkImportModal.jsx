/**
 * SP1 — import a whole folder of lectures in one pass.
 *
 * Convert the folder first (`pdf2md "C:\path\to\folder"` runs marker over every
 * PDF on the GPU, free and with no upload), then drop the .md files here. PDFs
 * are accepted too and go through the OCR chain one at a time, which is far
 * slower and bills per page.
 *
 * The text is written to Firestore and the local row is kept chunk-light: a
 * hundred decks of lecture text does not fit in the ~5MB localStorage quota.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { Button } from "../../../ui/Button.jsx";
import * as lecturesStore from "../../../stores/lectures.js";
import * as objectivesStore from "../../../stores/blockObjectives.js";
import { overwriteObjectivesInCloud, saveLectureAtoms, saveLectureToCloud, uploadLectureSource } from "../../../firebaseData.js";
import { assessTextQuality, extractWithSmartFallback } from "../../../ingest/pdfText.js";
import { extractObjectivesFromLecture } from "../../../ingest/objectives.js";
import { createObjectiveCommands } from "../../logic/objectives.js";
import { extractAtoms as extractAtomsForLecture, MIN_TEXT } from "./lectureStudy.js";
import { callAIJSON } from "../../../aiClient.js";
import {
  buildLectureRecord,
  buildLectureFromExtraction,
  filenameDate,
  filenameYear,
  parseLectureFilename,
} from "../../logic/lectureIngest.js";
import {
  applyToLectures,
  planBulkImport,
  runQueue,
  selectBestFiles,
  summarizePlan,
  toLocalRow,
  withSavedLecture,
} from "../../logic/bulkIngest.js";
import { guessSource, OFFICIAL, PRIOR_TERM, provenanceFor } from "../../../lectureProvenance.js";
import { startBackgroundJob } from "../../backgroundJobs.js";

const STATUS_LABEL = {
  queued: "queued",
  reading: "reading",
  objectives: "objectives…",
  atoms: "lecture facts…",
  done: "done",
  error: "failed",
};

export function BulkImportModal({ blockId, termId = null, userId = null, onClose, onImported, onCombineParts = null }) {
  const [plan, setPlan] = useState([]);
  const [files, setFiles] = useState([]);
  const [source, setSource] = useState(OFFICIAL);
  const [sourceLabel, setSourceLabel] = useState("");
  const [rows, setRows] = useState({}); // filename -> { status, note }
  const [running, setRunning] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [useLlm, setUseLlm] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const cancelled = useRef(false);

  const counts = useMemo(() => summarizePlan(plan), [plan]);

  const planFor = useCallback((chosen, from) => {
    const existing = lecturesStore.read(userId) || [];
    return planBulkImport(chosen, existing.filter((l) => l.blockId === blockId), blockId, { otherLectures: existing, source: from });
  }, [blockId, userId]);

  const chooseSource = useCallback((from) => {
    setSource(from);
    if (files.length) setPlan(planFor(files, from));
  }, [files, planFor]);

  const onFiles = useCallback(
    (fileList) => {
      setError(""); setSummary(""); setRows({});
      const raw = Array.from(fileList || []);
      // A folder pick that produces nothing is indistinguishable from a dead
      // button, so say what arrived.
      console.log("[bulk-import] files handed over:", raw.length, raw.slice(0, 3).map((f) => f.webkitRelativePath || f.name));
      if (!raw.length) {
        setError("The picker returned no files. If Chrome asked to upload and the prompt was dismissed, try again and confirm it.");
        return;
      }
      // Pick the folder and you get the PDFs, the markdown and marker's
      // per-document subfolders all at once; keep one file per lecture.
      const picked = selectBestFiles(raw);
      if (!picked.length) {
        setError(`Nothing importable in those ${raw.length} files — expected .md, .txt or .pdf.`);
        return;
      }
      setSkipped(raw.length - picked.length);
      const guess = guessSource(picked.map((file) => filenameDate(file.name)), new Date(), picked.map((file) => filenameYear(file.name)));
      const next = planFor(picked, guess.source);
      console.log("[bulk-import] kept", picked.length, "of", raw.length, "→ planned", next.length);
      if (!next.length) {
        setError(`Could not read a lecture number or title from any of those ${picked.length} files.`);
        return;
      }
      setFiles(picked); setSource(guess.source); setSourceLabel(guess.label);
      setPlan(next);
    },
    [planFor]
  );

  const setRow = useCallback((filename, patch) => {
    setRows((prev) => ({ ...prev, [filename]: { ...(prev[filename] || {}), ...patch } }));
  }, []);

  /** One lecture, end to end. Throws so the queue can record the failure. */
  const importOne = useCallback(
    async (entry) => {
      if (cancelled.current) throw new Error("cancelled");
      setRow(entry.filename, { status: "reading" });

      const isPdf = /\.pdf$/i.test(entry.filename) || entry.file.type === "application/pdf";
      let built;
      if (isPdf) {
        const { contentResult, method } = await extractWithSmartFallback(entry.file, null, {
          detectNumber: (name) => parseLectureFilename(name).number,
          userId,
          useLlm,
        });
        const quality = assessTextQuality(contentResult?.fullText || "");
        built = buildLectureFromExtraction({ filename: entry.filename, contentResult, method, blockId, termId, lectureDate: entry.lectureDate });
        if (quality?.quality === "poor") setRow(entry.filename, { note: quality.reason });
      } else {
        built = buildLectureRecord({ filename: entry.filename, text: await entry.file.text(), blockId, termId, lectureDate: entry.lectureDate });
      }
      if (built.error) throw new Error(built.error);
      Object.assign(built.lecture, provenanceFor(source, { label: sourceLabel }));

      const text = built.lecture.fullText || (built.lecture.chunks || []).map((c) => c.markdown || c.text || "").join("\n\n");

      // Fill the scheduled row rather than replacing it: it carries the date
      // Today plans from, and its id is what objectives and sessions point at.
      const current = lecturesStore.read(userId) || [];
      const { lecture: merged, action } = applyToLectures(current, built.lecture);
      let lecture = merged || built.lecture;
      if (userId) {
        if (isPdf) lecture = { ...lecture, sourceStoragePath: await uploadLectureSource(userId, lecture.id, entry.file) };
        const saved = await saveLectureToCloud(userId, lecture);
        if (!saved?.saved) throw new Error(`Lecture cloud save failed (${saved?.reason || "unknown reason"}).`);
      }
      // Cloud is authoritative; only a chunk-light lecture row is cached locally.
      (userId ? lecturesStore.writeCloudSaved : lecturesStore.write)(userId, withSavedLecture(lecturesStore.read(userId), toLocalRow(lecture)));
      setRow(entry.filename, { note: action === "filled" ? "filled the scheduled lecture" : "" });

      const commands = createObjectiveCommands({
        read: () => objectivesStore.read(userId) || {},
        write: (next) => objectivesStore.write(userId, next),
        notify: () => { try { window.dispatchEvent(new CustomEvent("rxt-objectives-updated")); } catch { /* non-DOM */ } },
      });
      setRow(entry.filename, { status: "objectives" });
      let objectiveCount = 0;
      try {
        const found = await extractObjectivesFromLecture(text, lecture, blockId);
        objectiveCount = found.length;
        if (found.length) commands.replaceLectureObjectives(blockId, lecture.id, found);
      } catch (e) {
        setRow(entry.filename, { note: "objectives failed: " + (e?.message || String(e)) });
      }

      setRow(entry.filename, { status: "atoms" });
      let atomCount = 0;
      if (text.trim().length >= MIN_TEXT) {
        try {
          const result = await extractAtomsForLecture(
            lecture,
            text,
            { callAIJSON, saveAtoms: saveLectureAtoms, userId }
          );
          atomCount = result.atoms?.length || 0;
        } catch (e) {
          setRow(entry.filename, { note: "atoms failed: " + (e?.message || String(e)) });
        }
      }

      setRow(entry.filename, {
        status: "done",
        note: `${objectiveCount} objectives · ${atomCount} supporting facts`,
      });
      return { objectiveCount, atomCount };
    },
    [blockId, termId, userId, useLlm, setRow, source, sourceLabel]
  );

  // Lectures already uploaded to another block are left out unless included.
  const runnable = useMemo(() => plan.filter((p) => p.action !== "keep" && (p.action !== "duplicate" || includeDuplicates)), [plan, includeDuplicates]);

  const run = useCallback(() => {
    if (!runnable.length || !source) return;
    cancelled.current = false;
    setRunning(true); setError(""); setSummary("");
    const total = runnable.length;
    startBackgroundJob({
      label: `Processing ${total} lecture${total === 1 ? "" : "s"}`,
      detail: `0/${total} complete`,
      run: async (update) => {
        const results = await runQueue(runnable, importOne, {
          concurrency: 3,
          onProgress: (done, count) => update(`${done}/${count} complete · you can keep studying`),
        });
        const ok = results.filter((r) => r.ok);
        const failed = results.filter((r) => !r.ok);
        if (userId) await overwriteObjectivesInCloud(userId, objectivesStore.read(userId) || {});
        onImported?.();
        if (!ok.length && failed.length) throw new Error(`All ${failed.length} lectures failed to process.`);
        return `${ok.length} complete${failed.length ? ` · ${failed.length} failed` : ""} · ${ok.reduce((n, r) => n + (r.value?.objectiveCount || 0), 0)} objectives`;
      },
    });
    onClose?.();
  }, [runnable, source, importOne, userId, onImported, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={running ? undefined : onClose}>
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-border bg-bg p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-start justify-between gap-2">
          <div className="text-lg font-bold text-text-1">Add lectures</div>
          <button type="button" onClick={onClose} disabled={running} className="p-1 text-text-3 hover:text-text-1" aria-label="Close">✕</button>
        </div>
        <p className="mb-3 text-xs text-text-3">One file per lecture: PDF, or the .md from pdf2md (much faster). Number and title come from the filename; a lecture already on the schedule is filled in, keeping its date. Objectives and key facts are extracted in the background.</p>

        {error && <div className="mb-3 rounded-lg border border-bad bg-bg-elevated p-3 text-xs text-bad">⚠ {error}</div>}
        {summary && <div className="mb-3 text-[13px] text-good">✓ {summary}</div>}

        <div className="mb-2 grid grid-cols-2 gap-2">
          <label className="flex cursor-pointer items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-3 text-sm text-text-1 hover:border-border-strong">
            Choose files
            <input
              type="file"
              multiple
              accept=".pdf,.md,.markdown,.txt"
              className="hidden"
              disabled={running}
              onChange={(e) => { const fs = Array.from(e.target.files || []); e.target.value = ""; onFiles(fs); }}
            />
          </label>
          <label className="flex cursor-pointer items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-3 text-sm text-text-1 hover:border-border-strong">
            Choose a folder
            <input
              type="file"
              webkitdirectory=""
              directory=""
              className="hidden"
              disabled={running}
              // Copy before resetting the input: e.target.files is a LIVE
              // FileList, so clearing the value empties the very list just
              // captured and the handler sees nothing.
              onChange={(e) => { const fs = Array.from(e.target.files || []); e.target.value = ""; onFiles(fs); }}
            />
          </label>
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-text-2">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={useLlm} onChange={(e) => setUseLlm(e.target.checked)} disabled={running} className="accent-accent" />
            AI cleanup for dense or scanned slides (slower)
          </label>
          {onCombineParts && <button type="button" className="underline" disabled={running} onClick={onCombineParts}>Several files are one lecture? Combine them</button>}
        </div>

        {plan.length > 0 && (
          <fieldset className="mb-3 rounded-lg border border-border p-3 text-[13px] text-text-2" disabled={running}>
            <legend className="px-1 text-xs text-text-3">Where are these from?{!source && " Pick one to import."}</legend>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="radio" name="lecture-source" checked={source === OFFICIAL} onChange={() => chooseSource(OFFICIAL)} className="accent-accent" />
              This term&apos;s course
            </label>
            <label className="mt-1 flex cursor-pointer items-center gap-2">
              <input type="radio" name="lecture-source" checked={source === PRIOR_TERM} onChange={() => chooseSource(PRIOR_TERM)} className="accent-accent" />
              An earlier term (marked unconfirmed until your course gives them)
            </label>
            {source === PRIOR_TERM && (
              <input aria-label="Name for this source" value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} placeholder="Name it, e.g. Jun 2026 term" maxLength={40}
                className="mt-2 w-full rounded border border-border bg-panel px-2 py-1 text-sm text-text-1" />
            )}
          </fieldset>
        )}

        {plan.length > 0 && (
          <div className="mb-3 font-mono text-[13px] text-text-3">
            {counts.total} lectures{skipped > 0 && ` · ignored ${skipped} other files (source PDFs, images, marker subfolders)`}
          </div>
        )}

        {plan.length > 0 && (
          <>
            <div className="mb-2 font-mono text-[13px] text-text-3">
              {counts.fill} filling an existing lecture ({counts.dated} of them scheduled) · {counts.add} new
              {counts.duplicate > 0 && ` · ${counts.duplicate} already in another block`}
              {counts.keep > 0 && ` · ${counts.keep} skipped, this term's version is already in`}
            </div>
            {counts.duplicate > 0 && (
              <div role="alert" className="mb-2 rounded border border-border p-2 text-[13px] text-warn">
                ⚠ {counts.duplicate} of these lectures already exist in another block with the same title. They will be skipped so the block is not duplicated.
                <label className="mt-1 flex items-center gap-2 text-text-2">
                  <input type="checkbox" checked={includeDuplicates} onChange={(e) => setIncludeDuplicates(e.target.checked)} />
                  Upload them anyway (only if this block really repeats those lectures)
                </label>
              </div>
            )}
            <div className="mb-3 flex-1 overflow-y-auto rounded-lg border border-border">
              <table className="w-full text-left text-[13px]">
                <tbody>
                  {plan.map((p) => {
                    const row = rows[p.filename] || {};
                    const status = row.status || "queued";
                    return (
                      <tr key={p.filename} className="border-b border-border last:border-0">
                        <td className="px-2 py-1 font-mono text-text-3">{p.lectureType} {p.lectureNumber ?? "—"}</td>
                        <td className="px-2 py-1 text-text-1">{p.lectureTitle}</td>
                        <td className="px-2 py-1 font-mono text-text-3">
                          {p.action === "keep" ? "skip · have this term's" : p.action === "fill" ? (p.movedFrom != null ? `fill · was ${p.movedFrom}` : p.fillsDate ? `fill · ${p.fillsDate}` : "fill") : p.action === "duplicate" ? (includeDuplicates ? "new · duplicate" : "skip · in another block") : "new"}
                        </td>
                        <td className={`px-2 py-1 font-mono ${status === "error" ? "text-bad" : status === "done" ? "text-good" : "text-text-2"}`}>
                          {STATUS_LABEL[status]}
                        </td>
                        <td className="px-2 py-1 font-mono text-text-3">{row.note || ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="flex gap-2">
          <Button onClick={run} disabled={!runnable.length || !source || running}>
            {running ? "Importing…" : `Import ${runnable.length || ""}`.trim()}
          </Button>
          {running && (
            <Button variant="outline" onClick={() => { cancelled.current = true; }}>
              Stop after the current ones
            </Button>
          )}
          <Button variant="outline" onClick={onClose} disabled={running}>Close</Button>
        </div>
      </div>
    </div>
  );
}

export default BulkImportModal;

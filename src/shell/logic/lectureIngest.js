/**
 * SP1 T6.1 — creating a lecture from a file, in the shell.
 *
 * Two paths, one record shape: markdown (pdf2md locally, drop the .md in) and
 * PDF, which goes through the extraction layer in src/ingest/pdfText.js first.
 * Objectives and the teaching map are separate steps the caller runs after the
 * record is saved; App still owns the batch upload queue.
 *
 * Pure — the caller owns the store writes and the extraction call.
 */

import { cleanLectureTitle } from "../../lectureTitle.js";
import { isRemoved, isUnconfirmed, numbersAfterRenumber, OFFICIAL, PRIOR_TERM } from "../../lectureProvenance.js";
import { multipartIdentity } from "./multipartLectures.js";

/** Handout wording the course site appends: "_students", "-Student Slides", "_Students_Post". */
const HANDOUT_TAIL = /[\s_-]+(?:updated[\s_]+)?(?:students?(?:[\s_-]*(?:slides|version|post))?|slides(?:[\s_-]*students?)?|(?:spring|summer|fall|winter)[\s_]+\d{4})$/i;

/**
 * Names as the course site exports them:
 *   2026-06-08_Lecture 01_PUBH_Foundations to Wellness - EOH_Slides.pdf
 *   DLA 04 _Antibiotics_Students_Post.pdf
 * The leading date is when that term gave it, never a lecture number, and the
 * title is everything between the slot and the handout wording.
 * Returns null for any other naming, which the caller parses as before.
 */
function parseCourseSiteName(filename) {
  const raw = String(filename || "").replace(/\.(?:pdf|pptx|md|markdown|txt)$/i, "").trim();
  const prefix = raw.match(/^(?:20\d{2}-\d{2}-\d{2}|20\d{2}(?=[-_ ]+DLA)|BPM\s*\d+)[\s_-]+/i);
  const rest = prefix ? raw.slice(prefix[0].length) : raw;
  const slot = rest.match(/^(DLA|LEC|Lecture)[\s_]*0*(\d{1,3})?([a-z])?(?=[\s_-]|$)/i);
  const tightSlot = slot?.[2] && /^\s*(?:_|-\S)/.test(rest.slice(slot[0].length));
  if (!prefix && !tightSlot && !(slot?.[2] && rest.includes("_"))) return null;

  let title = slot ? rest.slice(slot[0].length) : rest;
  title = title.replace(/^[\s_-]+/, "").replace(/^(?:PUBH|ETHC)[\s_]+/, "");
  while (HANDOUT_TAIL.test(title)) title = title.replace(HANDOUT_TAIL, "");
  title = title.replace(/_+/g, " ").replace(/\s+/g, " ").trim();
  return {
    type: slot?.[1].toUpperCase() === "DLA" ? "DLA" : "LEC",
    number: slot?.[2] ? parseInt(slot[2], 10) : null,
    suffix: slot?.[2] && slot[3] ? slot[3].toLowerCase() : null,
    title: title || cleanLectureTitle(filename),
  };
}

/** A year in brackets, as the Downloads automation writes it: "(2026)". */
const YEAR_TAG = /\s*[([](20\d{2})(?:-\d{2}-\d{2})?[)\]]\s*/g;

/** The year a file name is tagged with, or null. */
export function filenameYear(filename) {
  const tag = [...String(filename || "").matchAll(YEAR_TAG)][0];
  return tag ? Number(tag[1]) : null;
}

/** The teaching date a course-site filename starts with, or null. */
export function filenameDate(filename) {
  return String(filename || "").match(/^(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?=[\s_-])/)?.[1] || null;
}

/** "MSK Lecture 27 - Histology of the Skin.md" → type LEC, number 27, title. */
export function parseLectureFilename(rawFilename) {
  // "(2026)" says which year's deck this is. It is not a number, and left in
  // the title it would stop next year's copy matching the same lecture.
  const filename = String(rawFilename || "").replace(YEAR_TAG, " ").replace(/\s+(?=\.\w+$)/, "").replace(/\s{2,}/g, " ").trim();
  const courseSite = parseCourseSiteName(filename);
  if (courseSite) return courseSite;

  const base = cleanLectureTitle(filename);

  const typeMatch = base.match(/\b(DLA|CLIN|LEC|SG|LAB|US|IMCQ)\b/i);
  const type = typeMatch ? typeMatch[1].toUpperCase() : "LEC";

  // The number that follows the type word, else the first standalone number.
  // A trailing letter is part of the number ("DLA 2a"), not the start of the
  // title — the course splits a single DLA into 2a and 2b.
  const afterType = typeMatch ? base.slice(base.indexOf(typeMatch[0]) + typeMatch[0].length) : base;
  const numMatch =
    afterType.match(/\s*0*(\d{1,3})([a-z])?\b/i) ||
    base.match(/\b(?:lecture|lec)\s*0*(\d{1,3})([a-z])?\b/i) ||
    base.match(/\b0*(\d{1,3})([a-z])?\b/i);
  const number = numMatch ? parseInt(numMatch[1], 10) : null;
  const suffix = numMatch?.[2] ? numMatch[2].toLowerCase() : null;

  // Title = whatever follows the first " - " / " — ", else the whole name.
  const dash = base.match(/\s[-—–]\s(.+)$/);
  const beforeTail = dash && /^(?:before|after)\b/i.test(dash[1]);
  const title = (beforeTail ? base.replace(/\s*[-–—]\s*(?:before|after)\b.*$/i, "") : dash ? dash[1] : base).trim();

  return { type, number, suffix, title: title || base };
}

/** One chunk per markdown heading block, so long lectures stay navigable. */
export function chunkMarkdown(text, { maxChars = 4000 } = {}) {
  const body = String(text || "").trim();
  if (!body) return [];

  const sections = body.split(/\n(?=#{1,3}\s)/g).filter((s) => s.trim());
  const chunks = [];
  for (const section of sections.length ? sections : [body]) {
    if (section.length <= maxChars) {
      chunks.push({ markdown: section.trim() });
      continue;
    }
    // Oversized section: split on blank lines rather than mid-sentence.
    let buffer = "";
    for (const para of section.split(/\n\s*\n/)) {
      if ((buffer + para).length > maxChars && buffer) {
        chunks.push({ markdown: buffer.trim() });
        buffer = "";
      }
      buffer += (buffer ? "\n\n" : "") + para;
    }
    if (buffer.trim()) chunks.push({ markdown: buffer.trim() });
  }
  return chunks;
}

/**
 * Build the lecture record. Matches what App's uploader writes, so both shells
 * and the sync path read it identically.
 */
export function buildLectureRecord({ filename, text, blockId, termId = null, lectureDate = null, idgen }) {
  if (!blockId) return { error: "Pick a block first." };
  const body = String(text || "").trim();
  if (body.length < 50) return { error: "That file has almost no text in it." };

  const { type, number, suffix, title } = parseLectureFilename(filename);
  const newId =
    idgen?.() ??
    (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `lec_${Date.now()}`);

  return {
    lecture: {
      id: newId,
      blockId,
      termId,
      lectureType: type,
      lectureNumber: number,
      lectureSuffix: suffix,
      lectureTitle: title,
      filename,
      lectureDate,
      chunks: chunkMarkdown(body),
      extractionMethod: "markdown-upload",
      uploadedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
  };
}

/** Body text of a chunk, whichever shape the extractor produced. */
function chunkBody(chunk) {
  if (typeof chunk === "string") return chunk;
  return chunk?.markdown || chunk?.text || "";
}

function titleWithoutPartSuffix(title) {
  return String(title || "")
    .replace(/\s*[-–—]\s*(?:after|before)\b.*$/i, "")
    .replace(/\s*(?:\(\d+\)|\b(?:part|pt\.?)[\s-]*\d+|\s+(?:(?:part|pt\.?)[\s-]*)?(?:i{1,3}|iv|v|vi{0,3}))$/i, "")
    .trim();
}

/** Combine ordered files that are sections/parts of one logical lecture. */
export function combineLectureParts(parts = [], { lectureTitle = "" } = {}) {
  const usable = (parts || []).filter((part) => part?.lecture);
  if (!usable.length) return { error: "Choose at least one readable lecture file." };
  const slots = new Set(usable.map(({ lecture }) => `${lecture.blockId || ""}:${lecture.lectureType || "LEC"}:${lecture.lectureNumber ?? ""}:${lecture.lectureSuffix || ""}`));
  if (slots.size > 1) return { error: "Selected files identify different lecture numbers or types. Combine only files that belong to the same lecture." };
  const records = usable.map((part, index) => ({
    ...part,
    partNumber: index + 1,
    filename: part.filename || part.lecture.filename || `Part ${index + 1}`,
  }));
  const titles = records.map((part) => part.lecture.lectureTitle || "");
  const bases = titles.map(titleWithoutPartSuffix).filter(Boolean);
  // A single filename ending in a Roman numeral may be a real title (e.g. GI II).
  // Only interpret that suffix as a multipart marker when several files agree.
  const commonBase = records.length > 1 && bases.length === records.length &&
    bases.every((title) => title.toLowerCase() === bases[0].toLowerCase()) ? bases[0] : "";
  const identities = records.map(part => multipartIdentity({ ...part.lecture, filename: part.filename }));
  const matchingPartsTitle = records.length > 1 && identities.every(identity => identity && identity.key === identities[0]?.key) ? identities[0].title : "";
  const title = String(lectureTitle || matchingPartsTitle || commonBase || titles[0] || "Combined lecture").trim();
  const chunks = records.flatMap((part) => [
    { markdown: `## Part ${part.partNumber} · ${part.filename}`, sourceFile: part.filename, sourcePart: part.partNumber },
    ...(part.lecture.chunks || []).map((chunk) => ({ ...chunk, sourceFile: part.filename, sourcePart: part.partNumber })),
  ]);
  const text = chunks.map(chunkBody).filter(Boolean).join("\n\n");
  return {
    lecture: {
      ...records[0].lecture,
      lectureTitle: title,
      filename: records.map((part) => part.filename).join(" + "),
      lectureSuffix: null,
      chunks,
      fullText: text,
      sourceFiles: records.map((part) => ({ filename: part.filename, part: part.partNumber, extractionMethod: part.lecture.extractionMethod || null })),
      combinedParts: records.length,
    },
  };
}

/** Append explicitly selected parts to an already populated logical lecture. */
export function appendLectureParts(existing, incoming) {
  if (!existing || !incoming) return incoming;
  const oldFiles = Array.isArray(existing.sourceFiles) ? existing.sourceFiles : (existing.filename ? [{ filename: existing.filename }] : []);
  const incomingFiles = incoming.sourceFiles || [];
  if (!incomingFiles.length) return { ...incoming, ...existing, sourceFiles: oldFiles };
  const incomingNames = new Set(incomingFiles.map((file) => file.filename));
  const additions = [];
  for (const [index, file] of incomingFiles.entries()) {
    const partChunks = (incoming.chunks || []).filter((chunk) => chunk.sourceFile === file.filename);
    const oldPartNumber = oldFiles.find((old) => old.filename === file.filename)?.part;
    const partNumber = oldPartNumber || oldFiles.length + index + 1;
    additions.push({ markdown: `## Part ${partNumber} · ${file.filename}`, sourceFile: file.filename, sourcePart: partNumber }, ...partChunks);
  }
  const retainedChunks = (existing.chunks || []).filter((chunk) => !incomingNames.has(chunk.sourceFile));
  const chunks = [...retainedChunks, ...additions];
  const updatedFiles = incomingFiles.map((file) => {
    const old = oldFiles.find((item) => item.filename === file.filename);
    return { ...file, ...(old?.storagePath ? { storagePath: old.storagePath } : {}), ...(old?.part ? { part: old.part } : {}) };
  });
  const sourceFiles = [
    ...oldFiles.filter((file) => !incomingNames.has(file.filename)),
    ...updatedFiles,
  ];
  return {
    ...existing,
    ...incoming,
    id: existing.id,
    lectureTitle: existing.lectureTitle || incoming.lectureTitle,
    chunks,
    fullText: chunks.map(chunkBody).filter(Boolean).join("\n\n"),
    filename: sourceFiles.map((file) => file.filename).join(" + "),
    sourceFiles,
    combinedParts: sourceFiles.length,
  };
}

/**
 * Build the lecture record from a PDF extraction (src/ingest/pdfText.js).
 *
 * The filename stays the authority on type/number/title — it is how Louis names
 * lectures and it is what the .md path uses — with the extractor's own title
 * only filling in when the filename has nothing but the type and number in it.
 */
export function buildLectureFromExtraction({
  filename,
  contentResult,
  method = null,
  blockId,
  termId = null,
  lectureDate = null,
  idgen,
}) {
  if (!blockId) return { error: "Pick a block first." };

  const chunks = contentResult?.chunks?.length
    ? contentResult.chunks
    : contentResult?.sections || [];
  const fullText = String(
    contentResult?.fullText || chunks.map(chunkBody).join("\n\n") || ""
  ).trim();

  if (!fullText || fullText.length < 50) {
    return {
      error:
        method === "none" || !fullText
          ? "No text came out of that PDF — it is probably scanned images. Convert it with pdf2md and upload the .md."
          : "That PDF gave almost no text.",
    };
  }

  const { type, number, suffix, title } = parseLectureFilename(filename);
  const base = String(filename || "").replace(/\.[a-z0-9]+$/i, "").trim();
  // A filename like "ER LEC 02" carries no title of its own; take the extractor's.
  const titleIsBareSlot = title === base;
  const lectureTitle =
    (titleIsBareSlot && String(contentResult?.lectureTitle || "").trim()) || title;

  const newId =
    idgen?.() ??
    (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `lec_${Date.now()}`);
  const now = new Date().toISOString();

  return {
    lecture: {
      id: newId,
      blockId,
      termId,
      lectureType: type,
      lectureNumber: number ?? contentResult?.lectureNumber ?? null,
      lectureSuffix: suffix,
      lectureTitle,
      filename,
      lectureDate,
      chunks,
      fullText,
      subject: contentResult?.subject || contentResult?.discipline || "",
      summary: contentResult?.summary || "",
      slideImages: contentResult?.slideImages || [],
      pageCount: contentResult?.pageCount ?? chunks.length,
      extractionMethod: contentResult?.extractionMethod || method || "pdf-upload",
      extractionDiagnostics: contentResult?.extractionDiagnostics || null,
      uploadedAt: now,
      createdAt: now,
    },
  };
}

/**
 * Fields that belong to the schedule, not to the file being uploaded.
 *
 * A block's lectures arrive from the schedule import first: the right titles,
 * dates and week numbers, with no content. Uploading the deck fills that row
 * in. Replacing it instead — new id, tombstone the old — throws the schedule
 * away, and Today plans backwards from those dates.
 */
const SCHEDULE_FIELDS = ["lectureDate", "weekNumber", "dayOfWeek", "examDate", "studyMode"];

/**
 * Merge an upload into the lecture that is already there.
 *
 * Keeps the existing id, so nothing that points at this lecture — objectives,
 * performance, completion, atoms — is orphaned. Keeps the schedule fields
 * unless the upload explicitly carries one. Everything about the content comes
 * from the upload.
 */
export function fillLecture(existing, incoming) {
  const merged = { ...existing };

  for (const [key, value] of Object.entries(incoming)) {
    if (key === "id") continue; // the row keeps its identity
    if (SCHEDULE_FIELDS.includes(key)) {
      // Only overwrite a schedule field when the upload actually has one.
      if (value != null && value !== "") merged[key] = value;
      continue;
    }
    if (value !== undefined) merged[key] = value;
  }

  merged.previousLectureNumbers = numbersAfterRenumber(existing, incoming.lectureNumber);
  if (!merged.previousLectureNumbers.length) delete merged.previousLectureNumbers;

  // A schedule row's title is the curriculum's; keep it unless it was empty.
  if (existing.lectureTitle) merged.lectureTitle = existing.lectureTitle;
  merged.id = existing.id;
  merged.contentUpdatedAt = new Date().toISOString();
  return merged;
}

/**
 * Replace a same-slot lecture rather than adding a duplicate — the rule the
 * dedupe work landed on: same block, same type, same number, same title.
 * Returns the next list plus what happened, and the id it superseded so the
 * caller can tombstone it (or the cloud copy walks back in on the next pull).
 */
function sameNumberSlot(l, lecture) {
  return (
    l.blockId === lecture.blockId &&
    (l.lectureType || "LEC") === lecture.lectureType &&
    String(l.lectureNumber ?? "") === String(lecture.lectureNumber ?? "")
  );
}

/**
 * Titles are compared with the slot prefix stripped.
 *
 * The same lecture is stored both ways in real data: an older upload kept the
 * whole filename ("Lecture 01 - Endocrine System") while parseLectureFilename
 * takes the part after the dash ("Endocrine System"). Comparing raw strings
 * calls those two different lectures and duplicates the row.
 */
function normalizeTitle(value) {
  return String(value || "")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/^\s*(?:lecture|lec|dla|clin|sg|lab|us|imcq)\s*0*\d*\s*[-–—:]?\s*/i, "")
    // A department tag some copies of a file name keep and others lose.
    .replace(/^\s*(?:PUBH|ETHC)\b[\s_:–—-]*/, "")
    .trim()
    .toLowerCase();
}

function sameTitle(l, lecture) {
  const a = normalizeTitle(l.lectureTitle || l.filename);
  const b = normalizeTitle(lecture.lectureTitle || lecture.filename);
  return !!a && a === b;
}

/**
 * Whether a deck has already been uploaded into this row.
 *
 * The locally cached row never carries the text (toLocalRow empties `chunks`),
 * so an uploaded lecture is recognised by what the upload stamps on it. Judging
 * by text alone made every uploaded lecture look like an empty schedule row,
 * and a different lecture arriving with the same number overwrote it.
 */
export function hasLectureContent(l) {
  return !!((l.chunks || []).length || String(l.fullText || "").trim() || l.uploadedAt || l.extractionMethod || l.sourceStoragePath);
}

/** A schedule row: the slot exists, with dates, but no content has landed yet. */
const isEmptyStub = (l) => !hasLectureContent(l);

/**
 * Which existing lecture this upload belongs to.
 *
 * Exact slot first. Failing that, an empty stub with the same type and number —
 * schedule import creates those with a filename like "ER LEC 02" and no title
 * at all, so a title comparison never matches one and the upload lands as a
 * second LEC 2 next to the dated row it was meant to fill.
 *
 * A row that already has content and a different title is left alone: two real
 * lectures can share a number.
 */
export function findFillTarget(lectures, lecture) {
  const list = lectures || [];
  return (
    list.find((l) => sameNumberSlot(l, lecture) && sameTitle(l, lecture)) ||
    // The course's own deck for a prior-term lecture that has since moved to a
    // different number: same lecture, so it keeps its id and everything on it.
    (lecture.contentSource === OFFICIAL &&
      list.find((l) => (isUnconfirmed(l) || isRemoved(l)) && l.blockId === lecture.blockId &&
        (l.lectureType || "LEC") === lecture.lectureType && sameTitle(l, lecture))) ||
    list.find((l) => sameNumberSlot(l, lecture) && isEmptyStub(l)) ||
    null
  );
}

/** A prior-term deck must never overwrite content this term's course supplied. */
export function wouldDowngrade(existing, lecture) {
  return !!existing && lecture?.contentSource === PRIOR_TERM && hasLectureContent(existing) && !isUnconfirmed(existing);
}

/**
 * The same lecture already uploaded to a DIFFERENT block — the usual sign that a
 * whole block was uploaded into the wrong slot (FTM 1 landing again as FTM 2).
 * Within a block, findFillTarget already fills the existing row instead.
 */
export function findLectureInOtherBlocks(lectures, lecture) {
  if (!lecture?.blockId) return null;
  return (lectures || []).find((l) => l && !l.mergedInto && l.blockId && l.blockId !== lecture.blockId && sameTitle(l, lecture)) || null;
}

/**
 * Land an upload in the list.
 *
 * Default is to fill the row that is already there — keeping its id, and with
 * it every objective, session and completion record that points at it, plus the
 * schedule's dates. `mode: "replace"` keeps the old behaviour of swapping in a
 * brand new row, which the caller must then tombstone.
 */
export function upsertLecture(lectures, lecture, { mode = "fill", targetId = null } = {}) {
  const list = lectures || [];
  const existing = targetId
    ? list.find((candidate) => candidate?.id === targetId) || null
    : findFillTarget(list, lecture);

  // An explicit target is a promise from the caller (for example, “re-extract
  // this lecture”), not a best-effort hint. Silently falling through to `added`
  // mints a new id and strands objective/session links on the original row.
  if (targetId && !existing) {
    throw new Error("The selected lecture is no longer in this block. Refresh the lecture list and try again.");
  }

  if (!existing) {
    return { lectures: [...list, lecture], replacedId: null, filledId: null, action: "added" };
  }

  if (mode === "replace") {
    return {
      lectures: [...list.filter((l) => l.id !== existing.id), lecture],
      replacedId: existing.id,
      filledId: null,
      action: "replaced",
    };
  }

  const merged = fillLecture(existing, lecture);
  return {
    lectures: list.map((l) => (l.id === existing.id ? merged : l)),
    replacedId: null,
    filledId: existing.id,
    lecture: merged,
    action: "filled",
  };
}

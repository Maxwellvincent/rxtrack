/**
 * Lay out a source question stem the way board exams present it: the vignette
 * as a paragraph, lab results as a table, figure captions out of the stem,
 * and the lead-in question on its own line.
 *
 * School PDFs flatten bulleted lists into one line ("… show: • Serum glucose:
 * 550 mg/dL (Normal: 70-100 mg/dL) • Urinalysis: positive … Which of the
 * following …?"). Text without "•" bullets is returned unchanged as `intro`.
 */
const FIGURE = /^FIGURE\s+([A-Z0-9]{1,3})\s*[:.]?\s*(.*)$/i;
const ROW = /^([^:]{2,60}?):\s*(.+)$/;
const NORMAL = /\s*\((?:normal|ref(?:erence)?|N)\s*(?:range)?\s*[:=]?\s*([^)]+)\)\s*$/i;
const LEAD_IN = /(?:^|[.!?]\s+|\s)((?:Which|What|How|Where|Why|When|Who|In which|The most likely|This patient)\b[^?]*\?)\s*$/;

export function layoutStem(stem = "") {
  const text = String(stem || "").trim();
  const result = { intro: text, labs: [], bullets: [], figures: [], leadIn: "" };
  if (!text.includes("•")) return result;
  const [intro, ...items] = text.split(/\s*•\s*/);
  result.intro = intro.trim();
  if (items.length) {
    const last = items[items.length - 1];
    const lead = last.match(LEAD_IN);
    if (lead && lead.index + lead[0].length === last.length) {
      const start = last.lastIndexOf(lead[1]);
      if (start > 0) {
        result.leadIn = lead[1].trim();
        items[items.length - 1] = last.slice(0, start).trim();
      }
    }
  }
  for (const raw of items) {
    const item = raw.trim().replace(/[;,]\s*$/, "");
    if (!item) continue;
    const figure = item.match(FIGURE);
    if (figure) { result.figures.push({ id: figure[1].toUpperCase(), caption: figure[2].trim() }); continue; }
    const row = item.match(ROW);
    if (row) {
      const normal = row[2].match(NORMAL);
      result.labs.push({ label: row[1].trim(), value: (normal ? row[2].slice(0, normal.index) : row[2]).trim(), normal: normal ? normal[1].trim() : "" });
      continue;
    }
    result.bullets.push(item);
  }
  return result;
}

// geminiOcrProxy.js — lecture OCR with Gemini through our own Cloud Function.
//
// Gemini reads each slide as an image: all text, every label inside figures,
// and a short description of what each diagram shows. pdftotext and Mistral
// return only the words, so diagram-only facts (arrows, which lesion gives
// which finding) never reached the quiz writer. The API key lives in Secret
// Manager; the browser uploads the PDF to its own Storage folder and the
// function reads it from there.

import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "./firebase";
import { normalizeMarkerResult } from "./ocrShared";
import { canUseDatalabProxy, uploadForOcr } from "./markerDatalabProxy";

const isPdf = (file) => /pdf/i.test(file?.type || "") || /\.pdf$/i.test(file?.name || "");

/** Needs a signed-in user (Storage upload + callable auth) and a PDF. */
export function canUseGeminiOcr(userId, file) {
  return canUseDatalabProxy(userId) && isPdf(file);
}

/** @returns { markdown, chunks, slideImages, pageCount, method:"gemini-ocr" } */
export async function extractWithGeminiOcr(file, { userId, onProgress } = {}) {
  if (!userId) throw new Error("Gemini OCR needs a signed-in user");
  const path = await uploadForOcr(file, { userId, onProgress });
  onProgress?.("🔍 Gemini OCR — reading slides and figures…");
  const call = httpsCallable(getFunctions(app), "geminiOcr", { timeout: 9 * 60 * 1000 });
  const { data } = await call({ storagePath: path });
  if (!data?.markdown?.trim()) throw new Error("Gemini OCR returned no text");
  if (data.truncated) console.warn("Gemini OCR hit its output limit; the last pages may be missing");
  return normalizeMarkerResult(data.markdown, {}, { method: "gemini-ocr" });
}

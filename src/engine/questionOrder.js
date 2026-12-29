import { getBloomLevel } from "../bloomsTaxonomy.js";

export const REASONING_REVIEW_POLICY = "2026-10-30-source-grounding";
export const THIRD_ORDER_REVIEW_POLICY = "2026-11-23-hidden-two-link";

export const QUESTION_ORDER_LEVELS = ["first-order", "second-order", "third-order"];

export const QUESTION_ORDER_LABELS = {
  "first-order": "1st order · recognize",
  "second-order": "2nd order · apply a relationship",
  "third-order": "3rd order · integrate and predict",
};

export function normalizeQuestionOrder(value) {
  const text = String(value || "").trim().toLowerCase().replace(/\s+/g, "-");
  if (/^(?:1|first)(?:-?order)?$/.test(text)) return "first-order";
  if (/^(?:2|second)(?:-?order)?$/.test(text)) return "second-order";
  if (/^(?:3|third)(?:-?order)?$/.test(text)) return "third-order";
  return QUESTION_ORDER_LEVELS.includes(text) ? text : null;
}

export function objectiveBloomLevel(objective = {}) {
  const stored = Number(objective?.bloom_level);
  if (Number.isFinite(stored) && stored >= 1 && stored <= 6) return Math.round(stored);
  return getBloomLevel(objective?.objective || objective?.text || objective?.content || "").level;
}

/**
 * Bloom is a ceiling and a guide, not a claim that an objective is mastered.
 * A low-level objective can still get an application item, but a third-order
 * item should only be requested when the objective or its supplied facts can
 * support integration.
 */
export function objectiveOrderProfile(objective = {}) {
  const bloomLevel = objectiveBloomLevel(objective);
  // This flag is derived from multiple current-source, independently reviewed map
  // connections, not the writer or the verb alone. It permits an integration
  // attempt; the independent item review must still prove the actual chain.
  if(objective._sourceIntegrationAvailable===true)return {bloomLevel,primary:bloomLevel>=4?"third-order":"second-order",allowed:["first-order","second-order","third-order"]};
  if (bloomLevel <= 1) return { bloomLevel, primary: "first-order", allowed: ["first-order", "second-order"] };
  if (bloomLevel === 2) return { bloomLevel, primary: "second-order", allowed: ["first-order", "second-order"] };
  if (bloomLevel === 3) return { bloomLevel, primary: "second-order", allowed: ["first-order", "second-order", "third-order"] };
  return { bloomLevel, primary: "third-order", allowed: ["second-order", "third-order"] };
}

export function questionOrderDescription(level) {
  return {
    "first-order": "recognize or identify one supplied fact",
    "second-order": "use one supplied relationship to explain or predict a finding",
    "third-order": "integrate at least two supplied relationships, then predict, compare, or choose the downstream result",
  }[normalizeQuestionOrder(level)] || "apply the supplied objective and lecture evidence";
}

/** Create a transparent target mix for both lecture quizzes and Exam-style sets. */
export function buildOrderBlueprint({ objectives = [], count = 10 } = {}) {
  const total = Math.max(1, Number(count) || 1);
  const profiles = (objectives || []).map((objective) => ({
    id: objective?.id || objective?.code || null,
    text: objective?.objective || objective?.text || "",
    ...objectiveOrderProfile(objective),
    nextOrder: objective?._targetOrder || null,
    demonstratedOrders: objective?._demonstratedOrders || [],
  }));
  const hasHighOrderObjective = profiles.some((profile) => profile.bloomLevel >= 3);
  const hasThirdOrderObjective = profiles.some((profile) => profile.allowed.includes("third-order"));
  const adaptive = profiles.some(profile => profile.nextOrder);
  if (adaptive) {
    const targets = { "first-order": 0, "second-order": 0, "third-order": 0 };
    // Respect the allocator's objective quotas and actual next target. A fixed
    // 20% integration quota could otherwise contradict the learner's next step.
    const slots = (objectives || []).flatMap((objective, index) => {
      const profile = profiles[index];
      const requested = normalizeQuestionOrder(profile.nextOrder) || profile.primary;
      const order = profile.allowed.includes(requested) ? requested : profile.primary;
      return Array.from({ length: Math.max(1, Math.ceil(Number(objective._targetQuestionCount) || 1)) }, () => order);
    });
    for (let i = 0; i < total; i += 1) targets[slots[i % slots.length]] += 1;
    return { targets, objectiveTargets: profiles, hasThirdOrderObjective,
      rationale: "Follow each objective's demonstrated understanding and next practice target. Advance successful application to supported integration; repair recent misses before increasing depth." };
  }
  const first = total <= 3 ? 1 : Math.max(1, Math.round(total * 0.2));
  // Keep the target mix bounded for tiny quizzes: a one-question quiz cannot
  // simultaneously contain both its first- and third-order target.
  const third = hasThirdOrderObjective
    ? Math.min(Math.max(0, total - first), Math.max(1, Math.round(total * 0.2)))
    : 0;
  const second = Math.max(0, total - first - third);
  return {
    targets: { "first-order": first, "second-order": second, "third-order": third },
    objectiveTargets: profiles,
    rationale: hasHighOrderObjective
      ? "Use first-order items to establish the facts, second-order items to apply relationships, and third-order items only where the supplied objectives/facts support integration."
      : "Use first-order items to establish the facts and second-order items to apply the supplied relationships; do not manufacture third-order complexity from a low-level objective.",
    hasThirdOrderObjective,
  };
}

/** Best-effort structural classification used for analytics and display, not medical validation. */
export function classifyQuestionOrder(question = {}, objective = null) {
  if (isDemonstratedRecall(question)) return "first-order";
  const explicit = normalizeQuestionOrder(question?.orderLevel || question?.questionOrder);
  if (explicit) return explicit;
  const stem = String(question?.stem || "").replace(/\s+/g, " ").trim();
  const task = String(question?.taskType || "").toLowerCase();
  const sentences = stem.split(/[.!?]+/).filter(Boolean).length;
  const hasIntegration = /\b(after|because|therefore|consequently|downstream|if .*blocked|in addition|combined with|both .* and|which change would result|what would be expected next)\b/i.test(stem);
  const hasRelationship = /\b(mechanism|explain|expected|predict|relationship|compare|contrast|differentiate|next step|would occur|result in|leads to)\b/i.test(stem);
  const profile = objectiveOrderProfile(objective || {});
  if (hasIntegration && sentences >= 3 && profile.allowed.includes("third-order")) return "third-order";
  if (["clinical-application", "fresh-retest", "mechanism", "prediction", "relationship", "decision"].includes(task) || hasRelationship) {
    return "second-order";
  }
  return "first-order";
}

export function stampQuestionOrders(questions = [], objectives = []) {
  const byId = new Map((objectives || []).map((objective) => [String(objective.id || objective.code || ""), objective]));
  return (questions || []).map((question) => {
    const objective = (question?.objectiveIds || []).map((id) => byId.get(String(id))).find(Boolean) || (objectives.length === 1 ? objectives[0] : null);
    const profile = objectiveOrderProfile(objective || {});
    const classified = classifyQuestionOrder(question, objective);
    // Preserve the draft's integration claim for an explicit transfer task.
    // A low Bloom verb must not relabel it before the independent review.
    // verifyReasoningReview still requires two distinct source rules.
    const integrationDraft = objective?._targetOrder === "third-order" && classified === "third-order";
    const orderLevel = integrationDraft || profile.allowed.includes(classified) ? classified : profile.primary;
    return { ...question, orderLevel, bloomLevel: profile.bloomLevel };
  });
}

/** Distinguish a shallow/disconnected item from an unavailable or ungrounded reviewer. */
export function reasoningStructureIssue(reasoning){
 const order=normalizeQuestionOrder(reasoning?.orderLevel),required={"first-order":1,"second-order":2,"third-order":3}[order];
 if(!required)return 'unverifiable_reasoning';
 const steps=(Array.isArray(reasoning?.steps)?reasoning.steps:[]).map(step=>typeof step === "string" ? step.toLowerCase().replace(/^(?:step\s*)?\d+[.):\s-]+/i,"").replace(/[^\p{L}\p{N}]+/gu," ").trim() : "").filter(Boolean);
 if(reasoning.connectedChain!==true||reasoning.singleEndpoint!==true||reasoning.choiceShortcut!==false||reasoning.allStepsRequired!==true||new Set(steps).size<required)return 'insufficient_reasoning_depth';
 return null;
}
/** Validate a separate review's reasoning claim against the actual supplied source. */
export function verifyReasoningReview(review, question, cfg = {}) {
  const reasoning = review?.reasoning;
  const orderLevel = normalizeQuestionOrder(reasoning?.orderLevel);
  if (orderLevel !== "first-order" && isDemonstratedRecall(question)) return null;
  const steps = Array.isArray(reasoning?.steps) ? reasoning.steps.map(String).map(step => step.trim()).filter(Boolean) : [];
  const quotes = Array.isArray(reasoning?.sourceQuotes) ? reasoning.sourceQuotes.map(String).map(quote => quote.trim()).filter(Boolean) : [];
  const normalize = value => String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
  const trustedSchool = (cfg.examples || []).filter(example => example?.factualAuthority === true && example.correct && example.choices?.[example.correct])
    .map(example => {
      const answer = example.choices[example.correct];
      const renderedAnswer = answer && typeof answer === "object"
        ? Object.entries(answer).map(([key, value]) => `${key}: ${value}`).join("; ") : String(answer);
      return `${example.stem} Correct answer: ${renderedAnswer}.${example.explanation ? ` ${example.explanation}` : ""}`;
    });
  const source = normalize([cfg.lectureText || "", ...(cfg.atoms || []).map(atom => `${atom.term || ""} ${atom.content || ""}`), ...trustedSchool].join(" "));
  const objective = (cfg.objectives || []).find(item => (question.objectiveIds || []).includes(String(item.id || item.code)));
  if(reasoningStructureIssue(reasoning))return null;
  const withinProfile = objectiveOrderProfile(objective || {}).allowed.includes(orderLevel);
  // Bloom describes the objective verb. For an explicit integration assignment
  // require item-level evidence, never the writer's proposed label alone.
  const explicitIntegration = orderLevel === "third-order" && objective?._targetOrder === "third-order"
    && review.objectiveAligned === true && cfg.requireBlindKeyCheck === true && cfg.requireReasoningAudit === true;
  if (!withinProfile && !explicitIntegration && !(cfg.reasoningPolicy === "school" && orderLevel === "first-order")) return null;
  const quoteFloor = orderLevel === "third-order" ? 2 : 1;
  const supportedQuotes = [...new Set(quotes.map(normalize))].filter(quote => quote.length >= 16 && source.includes(quote));
  if (supportedQuotes.length < quoteFloor || supportedQuotes.length !== new Set(quotes.map(normalize)).size) return null;
  // A shorter substring of the same source sentence cannot be counted
  // twice to turn a single-rule application into an integration question.
  const independentQuotes = supportedQuotes.filter(q => !supportedQuotes.some(other => other !== q && other.includes(q)));
  if (independentQuotes.length < quoteFloor) return null;
  // When the original lecture is available, derived atoms alone cannot certify it.
  // A mistaken atom must not become its own evidence, as in the audited fascia item.
  const lecture = normalize(cfg.lectureText);
  if (!withinProfile && explicitIntegration && independentQuotes.filter(q => lecture.includes(q)).length < 2) return null;
  const school = normalize(trustedSchool.join(" "));
  if ((lecture.length >= 150 || school.length >= 16) && independentQuotes.filter(quote => lecture.includes(quote) || school.includes(quote)).length < quoteFloor) return null;
  const sourceBasis = supportedQuotes.some(quote => lecture.includes(quote)) ? "lecture"
    : supportedQuotes.some(quote => school.includes(quote)) ? "trusted-school-question" : "facts-only";
  return { status: "verified", version: 2, reviewPolicy: REASONING_REVIEW_POLICY, ...(orderLevel === "third-order" ? {integrationPolicy:THIRD_ORDER_REVIEW_POLICY} : {}), sourceBasis, connectedChain: true, singleEndpoint: true, choiceShortcut: false, orderLevel, steps: steps.slice(0, 6), sourceQuotes: quotes.slice(0, 6) };
}

/** Old saved questions remain stored, but cannot bypass the updated advanced-reasoning gate. */
export function hasCurrentReasoningAudit(question) {
  const audit = question?.reasoningAudit;
  if (isDemonstratedRecall(question) && normalizeQuestionOrder(audit?.orderLevel) !== "first-order") return false;
  return audit?.status === "verified" && audit.version >= 2 && audit.connectedChain === true
    && audit.singleEndpoint === true && audit.choiceShortcut === false;
}
import { isDemonstratedRecall } from "./questionClarity.js";

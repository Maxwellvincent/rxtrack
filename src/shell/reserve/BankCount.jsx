import * as generatedQuestionsStore from "../../stores/generatedQuestions.js";
import { useStoreResource } from "../hooks/useStoreResource.js";
import { bankStatusLabel, useQuestionBankJob } from "./cloudQuestionBank.js";
import { advancedReserve } from "./questionReserve.js";

/** A lecture row's ready questions: "⚡ Bank: 12/60 ready · building in the cloud". Nothing until some exist or a cloud job does. */
export function BankCount({ userId, lectureId }) {
  const job = useQuestionBankJob(userId, lectureId);
  const pool = useStoreResource(generatedQuestionsStore, userId);
  if (!userId) return null;
  const ready = advancedReserve(pool.data?.[lectureId]?.questions || []).length;
  const label = bankStatusLabel(job, ready) || (ready ? `${ready} question${ready === 1 ? "" : "s"} ready` : null);
  return label ? <span title="Reviewed questions built in the background, ready before you start a quiz">⚡ {label}</span> : null;
}

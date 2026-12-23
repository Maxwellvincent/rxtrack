import * as generatedQuestionsStore from "../../stores/generatedQuestions.js";
import { useStoreResource } from "../hooks/useStoreResource.js";
import { bankStatusLabel, useQuestionBankJob } from "./cloudQuestionBank.js";
import { lectureReadyCount } from "./useQuestionReserveBuilder.js";

/** A lecture row's ready questions: "⚡ Bank: 12/60 ready · building in the cloud". Nothing until some exist or a cloud job does. */
export function BankCount({ userId, lectureId }) {
  const job = useQuestionBankJob(userId, lectureId);
  useStoreResource(generatedQuestionsStore, userId);
  if (!userId) return null;
  const ready = lectureReadyCount(userId, lectureId);
  const label = bankStatusLabel(job, ready) || (ready ? `${ready} question${ready === 1 ? "" : "s"} ready` : null);
  return label ? <span title="Reviewed questions built in the background, ready before you start a quiz">⚡ {label}</span> : null;
}

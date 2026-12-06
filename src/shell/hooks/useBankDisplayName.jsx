import { createContext, useCallback, useContext } from "react";
import { cleanLectureTitle } from "../../lectureTitle.js";
import { bankDisplayName } from "../logic/bankDisplayName.js";
import { useQuestionBankMeta } from "./useQuestionBankMeta.js";

// One provider at the top of the signed-in shell resolves bank names from the
// shared bank meta, so a rename in any block shows on every screen. Without a
// provider (isolated component tests) names fall back to the cleaned filename.
const BankNameContext = createContext((filename) => cleanLectureTitle(filename));

export function BankNameProvider({ userId, children }) {
  const meta = useQuestionBankMeta(userId);
  const nameOf = useCallback((filename) => bankDisplayName(meta.data, filename), [meta.data]);
  return <BankNameContext.Provider value={nameOf}>{children}</BankNameContext.Provider>;
}

/** `(filename) => name` — the learner's name for a school question bank. */
export function useBankDisplayName() {
  return useContext(BankNameContext);
}

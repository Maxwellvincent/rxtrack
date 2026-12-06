import { describe, expect, it } from "vitest";
import { bankDisplayName, bankMetaEntry } from "./bankDisplayName.js";

const meta = {
  a: { filename: "NB2+ESOFT+QUIZ+7.pdf", displayName: "ESoft 7 · Renal" },
  b: { filename: "IMCQ_KEY_06.pdf", aliases: ["IMCQ KEY 06 old.pdf"], displayName: "IMCQ 6" },
  c: { filename: "Week_15_BEHS.pdf" },
};

describe("bankDisplayName", () => {
  it("uses the renamed name wherever the bank's filename is shown", () => {
    expect(bankDisplayName(meta, "NB2+ESOFT+QUIZ+7.pdf")).toBe("ESoft 7 · Renal");
  });
  it("matches a bank by an earlier filename kept as an alias", () => {
    expect(bankMetaEntry(meta, "IMCQ KEY 06 old.pdf")).toBe(meta.b);
    expect(bankDisplayName(meta, "IMCQ KEY 06 old.pdf")).toBe("IMCQ 6");
  });
  it("falls back to the cleaned filename for a bank never renamed or without meta", () => {
    expect(bankDisplayName(meta, "Week_15_BEHS.pdf")).toBe("Week 15 BEHS");
    expect(bankDisplayName({}, "Other+Bank.pdf")).toBe("Other Bank");
    expect(bankDisplayName(null, "")).toBe("");
  });
});

export interface DeliveryContract {
  contractId: string;
  contextVersion: number;
  inputEventId: string;
  inputSha256: string;
  items: Array<{ id: string; requestQuote: string }>;
}

export function validateDeliveryCoverage(contract: DeliveryContract, reviews: Array<{
  deliverableId?: string; status: string; statementIndexes: number[]; responseExcerpt?: string;
}>, statements: Array<{ text: string; use?: string }>): void {
  const ids = reviews.map(item => item.deliverableId);
  if (ids.length !== contract.items.length || new Set(ids).size !== ids.length
    || contract.items.some(item => !ids.includes(item.id))) {
    throw new Error("Delivery contract requires exactly one review for every atomic item; missing or duplicate items cannot be marked delivered.");
  }
  for (const item of reviews) {
    const excerpt = item.responseExcerpt?.trim();
    if (!excerpt || !item.statementIndexes.some(index => statements[index]?.text.includes(excerpt))) {
      throw new Error("Each delivery item needs an exact responseExcerpt in its final statements, including an explicit blocker for unfinished items.");
    }
    if (item.status === "answered" && item.statementIndexes.every(index => statements[index]?.use === "evidence_gap")) {
      throw new Error("An evidence gap cannot stand in for an answered deliverable.");
    }
  }
}

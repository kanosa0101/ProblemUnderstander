export function validateDatabaseQueryParams(params) {
  if (params.operation !== "europepmc_fulltext_search") return true;

  if (typeof params.term !== "string" || !params.term.trim()) {
    throw new Error("europepmc_fulltext_search requires term.");
  }
  const terms = params.locatorTerms;
  if (!Array.isArray(terms) || terms.length < 1 || terms.length > 12) {
    throw new Error("europepmc_fulltext_search requires 1 to 12 locatorTerms.");
  }
  if (terms.some(term => typeof term !== "string" || !term.trim() || term.length > 120)) {
    throw new Error("locatorTerms must contain non-empty strings of at most 120 characters.");
  }
  return true;
}

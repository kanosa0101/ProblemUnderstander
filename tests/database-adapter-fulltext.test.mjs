import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function runAdapterWithApiResponses(articleOrArticles, maxResults = 5, term = 'METHODS:"TNFAIP3" AND METHODS:"IL-23p19"') {
  const articles = Array.isArray(articleOrArticles) ? articleOrArticles : [articleOrArticles];
  const python = process.env.BIOPROBLEM_PYTHON || "python";
  const code = [
    "import json, runpy, sys",
    "from urllib.parse import urlparse",
    "namespace = runpy.run_path(r'scripts/database_adapter.py', run_name='bio_adapter_test')",
    "calls = []",
    "timeouts = []",
    "class Response:",
    "    def __init__(self, body): self.body = body",
    "    def __enter__(self): return self",
    "    def __exit__(self, *args): return False",
    "    def read(self, *args): return self.body",
    "def fake_urlopen(request, timeout=20):",
    "    url = request.full_url",
    "    calls.append(url)",
    "    timeouts.append(timeout)",
    "    if urlparse(url).path.endswith('/search'):",
    `        payload = ${JSON.stringify(JSON.stringify({
      request: { query: 'METHODS:"TNFAIP3" AND METHODS:"IL-23p19"', resultType: "core", pageSize: maxResults, format: "json", cursorMark: "*" },
      hitCount: articles.length,
      nextCursorMark: "*",
      resultList: { result: articles },
    }))}`,
    "        return Response(payload.encode('utf-8'))",
    "    if urlparse(url).path.endswith('/fullTextXML'):",
    "        return Response(b'''<article><body><sec><title>Results</title><p>TNFAIP3 was detected in the pathway.</p><p>TNFAIP3 knockdown changed IL23A mRNA in these cells.</p><sec><title>Validation</title><p>IL-23p19 protein was measured separately.</p></sec></sec></body></article>''')",
    "    raise AssertionError('Unexpected URL: ' + url)",
    "namespace['invoke'].__globals__['urlopen'] = fake_urlopen",
    "result = namespace['invoke']({",
    "    'operation': 'europepmc_fulltext_search',",
    "    'term': " + JSON.stringify(term) + ",",
    `    'max_results': ${maxResults},`,
    "    'locator_terms': ['TNFAIP3', 'IL23A', 'IL-23p19', 'mRNA'],",
    "})",
    "print(json.dumps({'result': result, 'calls': calls, 'timeouts': timeouts}))",
  ].join("\n");
  const completed = spawnSync(python, ["-c", code], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(completed.status, 0, completed.stderr);
  return JSON.parse(completed.stdout);
}

test("Europe PMC full-text search records open-access passage locators", () => {
  const article = {
    id: "12345",
    source: "MED",
    pmid: "12345",
    pmcid: "PMC12345",
    doi: "10.1000/example",
    title: "A test study",
    authorString: "Example A et al.",
    journalTitle: "Journal of Tests",
    pubYear: "2025",
    isOpenAccess: "Y",
    inEPMC: "Y",
    inPMC: "Y",
    citedByCount: 0,
    pubTypeList: { pubType: ["journal article"] },
    fullTextUrlList: { fullTextUrl: [{ availability: "Open access", documentStyle: "html", site: "Europe_PMC" }] },
  };

  const { result, calls } = runAdapterWithApiResponses(article);
  assert.equal(result.status, "ok");
  assert.equal(result.operation, "europepmc_fulltext_search");
  assert.equal(result.data.hitCount, 1);
  assert.equal(result.data.returned, 1);
  assert.match(result.data.searchQuery, /OPEN_ACCESS:y/u);
  assert.match(result.data.searchQuery, /IN_EPMC:y/u);
  assert.match(decodeURIComponent(new URL(calls[0]).searchParams.get("query")), /OPEN_ACCESS:y/u);
  assert.match(decodeURIComponent(new URL(calls[0]).searchParams.get("query")), /IN_EPMC:y/u);
  assert.equal(result.data.results[0].paperId, "PMID:12345");
  assert.equal(result.data.results[0].pmcid, "PMC12345");
  assert.equal(result.data.results[0].fullTextStatus, "scanned");
  assert.equal(result.data.results[0].matches[0].locator, "Results; paragraph 2");
  assert.deepEqual(result.data.results[0].matches[0].matchTerms, ["TNFAIP3", "IL23A", "mRNA"]);
  assert.match(result.data.results[0].matches[0].passage, /TNFAIP3 knockdown changed IL23A mRNA/);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /\/search\?/);
  assert.match(calls[1], /\/PMC12345\/fullTextXML$/);
});

test("Europe PMC full-text search marks records without OA full text as unavailable", () => {
  const article = {
    id: "67890",
    source: "MED",
    pmid: "67890",
    pmcid: null,
    doi: "10.1000/abstract-only",
    title: "Abstract only",
    authorString: "Example B et al.",
    journalTitle: "Journal of Tests",
    pubYear: "2024",
    isOpenAccess: "N",
    inEPMC: "Y",
    inPMC: "N",
    citedByCount: 0,
    pubTypeList: { pubType: ["journal article"] },
    fullTextUrlList: { fullTextUrl: [] },
  };

  const { result, calls } = runAdapterWithApiResponses(article);
  assert.equal(result.status, "ok");
  assert.equal(result.data.results[0].fullTextStatus, "not_available");
  assert.deepEqual(result.data.results[0].matches, []);
  assert.equal(calls.length, 1);
});

test("Europe PMC full-text search does not duplicate caller-provided full-text filters", () => {
  const article = {
    id: "12345", source: "MED", pmid: "12345", pmcid: null, title: "Filtered search",
    authorString: "Example A et al.", journalTitle: "Journal of Tests", pubYear: "2025",
    isOpenAccess: "N", inEPMC: "N", pubTypeList: { pubType: ["journal article"] },
  };
  const { result } = runAdapterWithApiResponses(
    article,
    5,
    'METHODS:"TNFAIP3" AND METHODS:"IL-23p19" AND OPEN_ACCESS:y AND IN_EPMC:y',
  );
  assert.equal((result.data.searchQuery.match(/OPEN_ACCESS:y/giu) ?? []).length, 1);
  assert.equal((result.data.searchQuery.match(/IN_EPMC:y/giu) ?? []).length, 1);
});

test("Europe PMC full-text search bounds full-text requests and marks the remaining candidates unscanned", () => {
  const articles = Array.from({ length: 6 }, (_, index) => ({
    id: String(12345 + index),
    source: "MED",
    pmid: String(12345 + index),
    pmcid: `PMC${12345 + index}`,
    doi: `10.1000/example-${index}`,
    title: `Open access study ${index}`,
    authorString: "Example A et al.",
    journalTitle: "Journal of Tests",
    pubYear: "2025",
    isOpenAccess: "Y",
    inEPMC: "Y",
    inPMC: "Y",
    citedByCount: 0,
    pubTypeList: { pubType: ["journal article"] },
    fullTextUrlList: { fullTextUrl: [{ availability: "Open access", documentStyle: "html", site: "Europe_PMC" }] },
  }));

  const { result, calls, timeouts } = runAdapterWithApiResponses(articles, 20);
  assert.equal(result.status, "ok");
  assert.equal(result.data.returned, 6);
  assert.equal(calls.length, 5);
  assert.equal(timeouts[0], 15);
  assert.deepEqual(timeouts.slice(1), [10, 10, 10, 10]);
  assert.deepEqual(
    result.data.results.map((article) => article.fullTextStatus),
    ["scanned", "scanned", "scanned", "scanned", "not_scanned_limit", "not_scanned_limit"],
  );
  assert.match(result.data.results[4].fullTextNote, /per-query full-text scan limit/i);
  assert.deepEqual(result.data.results[4].matches, []);
});

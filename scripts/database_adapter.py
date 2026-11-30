#!/usr/bin/env python3
"""Thin JSON adapter over the project's reused biological database APIs."""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from xml.etree import ElementTree

API_DIR = Path(__file__).resolve().parents[1] / "vendor" / "GeneAgent" / "apis"
sys.path.insert(0, str(API_DIR))

from get_complex_for_gene_set import get_complex_for_gene_set
from get_disease_for_single_gene import get_disease_for_single_gene
from get_domain_for_single_gene import get_domain_for_single_gene
from get_enrichment_for_gene_set import get_enrichment_for_gene_set
from get_gene_summary_for_single_gene import get_gene_summary_for_single_gene
from get_interactions_for_gene_set import get_interactions_for_gene_set
from get_pathway_for_gene_set import get_pathway_for_gene_set
from get_pubmed_articles import get_pubmed_articles


OPERATIONS = {
    "gene_summary": ("NCBI Gene", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"),
    "gene_enrichment": ("g:Profiler", "https://biit.cs.ut.ee/gprofiler/"),
    "pathway": ("Enrichr", "https://maayanlab.cloud/Enrichr/"),
    "complex": ("NCBI PubTator3", "https://www.ncbi.nlm.nih.gov/research/pubtator3-api/"),
    "interactions": ("NCBI PubTator", "https://www.ncbi.nlm.nih.gov/research/pubtator-api/"),
    "disease": ("NCBI PubTator", "https://www.ncbi.nlm.nih.gov/research/pubtator-api/"),
    "domain": ("NCBI PubTator", "https://www.ncbi.nlm.nih.gov/research/pubtator-api/"),
    "pubmed_candidates": ("PubMed E-utilities", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"),
    "europepmc_fulltext_search": ("Europe PMC REST", "https://www.ebi.ac.uk/europepmc/webservices/rest/search"),
}

EUROPE_PMC_BASE = "https://www.ebi.ac.uk/europepmc/webservices/rest"
EUROPE_PMC_SEARCH_TIMEOUT_SECONDS = 15
EUROPE_PMC_FULLTEXT_TIMEOUT_SECONDS = 10
EUROPE_PMC_MAX_FULLTEXT_SCANS = 4


def fulltext_matches(xml_text, locator_terms):
    root = ElementTree.fromstring(xml_text)
    body = root.find(".//{*}body")
    if body is None:
        return []

    matches = []
    paragraph_number = 0

    def local_name(element):
        return element.tag.rsplit("}", 1)[-1]

    def walk(element, section_path):
        nonlocal paragraph_number
        if local_name(element) == "sec":
            title = next((child for child in element if local_name(child) == "title"), None)
            if title is not None:
                heading = " ".join("".join(title.itertext()).split())
                if heading:
                    section_path = [*section_path, heading]

        if local_name(element) == "p":
            paragraph_number += 1
            passage = " ".join("".join(element.itertext()).split())
            spans = []
            matched_terms = []
            for term in locator_terms:
                found = re.search(re.escape(term), passage, flags=re.IGNORECASE)
                if found:
                    spans.append(found.span())
                    matched_terms.append(term)
            if spans:
                start = max(0, min(span[0] for span in spans) - 160)
                end = min(len(passage), max(span[1] for span in spans) + 240)
                matches.append((len(matched_terms), paragraph_number, {
                    "locator": f"{' > '.join(section_path) or 'Body'}; paragraph {paragraph_number}",
                    "matchTerms": matched_terms,
                    "passage": passage[start:end],
                }))
            return

        for child in element:
            walk(child, section_path)

    walk(body, [])
    return [match for _, _, match in sorted(matches, key=lambda item: (-item[0], item[1]))[:5]]


def search_europepmc_fulltext(term, max_results, locator_terms):
    if not term:
        raise ValueError("europepmc_fulltext_search requires term.")
    if not isinstance(max_results, int) or not 1 <= max_results <= 20:
        raise ValueError("europepmc_fulltext_search max_results must be an integer from 1 to 20.")
    if not isinstance(locator_terms, list) or not locator_terms or len(locator_terms) > 12:
        raise ValueError("europepmc_fulltext_search requires 1 to 12 locator_terms.")
    clean_terms = [value.strip() for value in locator_terms if isinstance(value, str) and value.strip()]
    if len(clean_terms) != len(locator_terms):
        raise ValueError("locator_terms must contain non-empty strings.")

    # This operation promises passage-level inspection, so restrict candidate
    # discovery to records that Europe PMC marks as open-access full text.
    # locator_terms are only used after retrieval to locate passages; they do
    # not filter the candidate set.
    query = term
    required_filters = []
    if not re.search(r"\bOPEN_ACCESS\s*:", query, flags=re.IGNORECASE):
        required_filters.append("OPEN_ACCESS:y")
    if not re.search(r"\bIN_EPMC\s*:", query, flags=re.IGNORECASE):
        required_filters.append("IN_EPMC:y")
    if required_filters:
        query = f"({query}) AND {' AND '.join(required_filters)}"

    query_params = urlencode({
        "query": query,
        "format": "json",
        "resultType": "core",
        "pageSize": max_results,
    })
    search_request = Request(
        f"{EUROPE_PMC_BASE}/search?{query_params}",
        headers={"Accept": "application/json", "User-Agent": "ProblemUnderstander/0.1"},
    )
    with urlopen(search_request, timeout=EUROPE_PMC_SEARCH_TIMEOUT_SECONDS) as response:
        payload = json.load(response)

    result_list = payload.get("resultList")
    if not isinstance(result_list, dict):
        raise ValueError("Europe PMC response did not contain a result list.")
    records = result_list.get("result", [])
    if isinstance(records, dict):
        records = [records]
    if not isinstance(records, list):
        raise ValueError("Europe PMC response contained an invalid result list.")

    articles = []
    fulltext_scans = 0
    for record in records[:max_results]:
        pmid = record.get("pmid")
        pmcid = record.get("pmcid")
        open_access = record.get("isOpenAccess") == "Y"
        article = {
            "paperId": f"PMID:{pmid}" if pmid else None,
            "pmid": pmid,
            "pmcid": pmcid,
            "doi": record.get("doi"),
            "title": record.get("title"),
            "authorString": record.get("authorString"),
            "journalTitle": record.get("journalTitle"),
            "pubYear": record.get("pubYear"),
            "publicationTypes": (record.get("pubTypeList") or {}).get("pubType", []),
            "openAccess": open_access,
            "fullTextStatus": "not_available",
            "matches": [],
        }
        if open_access and pmcid and fulltext_scans >= EUROPE_PMC_MAX_FULLTEXT_SCANS:
            article["fullTextStatus"] = "not_scanned_limit"
            article["fullTextNote"] = (
                "Open full text was not fetched because the per-query full-text scan limit was reached. "
                "Narrow the query or run another focused search."
            )
        elif open_access and pmcid:
            fulltext_scans += 1
            fulltext_request = Request(
                f"{EUROPE_PMC_BASE}/{pmcid}/fullTextXML",
                headers={"Accept": "application/xml", "User-Agent": "ProblemUnderstander/0.1"},
            )
            try:
                with urlopen(fulltext_request, timeout=EUROPE_PMC_FULLTEXT_TIMEOUT_SECONDS) as response:
                    xml_text = response.read().decode("utf-8")
                article["matches"] = fulltext_matches(xml_text, clean_terms)
                article["fullTextStatus"] = "scanned"
            except Exception as error:
                article["fullTextStatus"] = "fetch_error"
                article["fullTextError"] = f"{type(error).__name__}: {error}"
        articles.append(article)

    return {
        "searchQuery": query,
        "hitCount": payload.get("hitCount"),
        "returned": len(articles),
        "results": articles,
    }


def parse_json_text(value):
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return value


def invoke(request):
    operation = request.get("operation")
    if operation not in OPERATIONS:
        raise ValueError(f"Unsupported operation: {operation}")

    gene_name = (request.get("gene_name") or "").strip()
    gene_set = (request.get("gene_set") or "").strip()
    species = request.get("species")
    term = (request.get("term") or "").strip()
    locator_terms = request.get("locator_terms") or []
    max_results = request.get("max_results", 5)

    if operation == "gene_summary":
        if not gene_name or species not in {"Homo", "Mus"}:
            raise ValueError("gene_summary requires gene_name and species='Homo' or 'Mus'.")
        result = get_gene_summary_for_single_gene(gene_name, species)
        scope_note = "The upstream summary function queries a gene symbol against the selected Homo/Mus label."
    elif operation == "gene_enrichment":
        if not gene_set:
            raise ValueError("gene_enrichment requires gene_set.")
        result = get_enrichment_for_gene_set(gene_set)
        scope_note = "The upstream function is hard-coded to g:Profiler organism hsapiens."
    elif operation == "pathway":
        if not gene_set:
            raise ValueError("pathway requires gene_set.")
        result = get_pathway_for_gene_set(gene_set)
        scope_note = "The upstream function queries fixed human pathway libraries."
    elif operation == "complex":
        if not gene_set:
            raise ValueError("complex requires gene_set.")
        result = get_complex_for_gene_set(gene_set)
        scope_note = "Treat returned complexes as database observations; the API call does not apply the full experiment context."
    elif operation == "interactions":
        gene_set = gene_set or gene_name
        if not gene_set:
            raise ValueError("interactions requires gene_set.")
        result = get_interactions_for_gene_set(gene_set)
        scope_note = "Treat returned interactions as database observations; the API call does not apply the full experiment context."
    elif operation == "disease":
        if not gene_name:
            raise ValueError("disease requires gene_name.")
        result = get_disease_for_single_gene(gene_name)
        scope_note = "The upstream disease API does not filter on the ProblemUnderstander experimental conditions."
    elif operation == "domain":
        if not gene_name:
            raise ValueError("domain requires gene_name.")
        result = get_domain_for_single_gene(gene_name)
        scope_note = "The upstream domain API does not filter on the ProblemUnderstander experimental conditions."
    elif operation == "pubmed_candidates":
        if not term:
            raise ValueError("pubmed_candidates requires term.")
        result = get_pubmed_articles(term)
        scope_note = "Candidate discovery only; the upstream function returns at most five titles and abstracts, without full-text locators."
    else:
        result = search_europepmc_fulltext(term, max_results, locator_terms)
        scope_note = "Europe PMC search hits are candidates only. Full-text XML is scanned only when the record is marked open access and has a PMCID; passage locators are search aids requiring review, and missing/unavailable full text does not establish absence."

    source, source_url = OPERATIONS[operation]
    parsed = parse_json_text(result)
    status = "ok"
    if isinstance(parsed, str) and parsed.lower().startswith("error"):
        status = "error"

    return {
        "status": status,
        "operation": operation,
        "source": source,
        "sourceUrl": source_url,
        "query": {
            "geneName": gene_name or None,
            "geneSet": gene_set or None,
            "species": species,
            "term": term or None,
            "maxResults": max_results if operation == "europepmc_fulltext_search" else None,
            "locatorTerms": locator_terms if operation == "europepmc_fulltext_search" else None,
        },
        "observedAt": datetime.now(timezone.utc).isoformat(),
        "scopeNote": scope_note,
        "data": parsed,
    }


def main():
    # The Pi host reads stdout as UTF-8; a legacy Windows console code page
    # (for example GBK) would otherwise crash on non-ASCII database records.
    for stream in (sys.stdin, sys.stdout):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    try:
        request = json.load(sys.stdin)
        response = invoke(request)
    except Exception as error:  # Return a structured tool error to Pi.
        response = {
            "status": "error",
            "errorType": type(error).__name__,
            "error": str(error),
            "observedAt": datetime.now(timezone.utc).isoformat(),
        }
    print(json.dumps(response, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()

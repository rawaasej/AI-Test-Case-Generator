# -*- coding: utf-8 -*-
"""
Generic process test-case generator.
Input : any process document (PDF, DOCX, TXT, MD).
Output: one YAML file per scenario, exactly as many files as the process has distinct paths.
No domain, no hardcoded examples, no chequier/bank references anywhere.
"""
import fitz  # PyMuPDF
import sys
import os
import re
import json
import unicodedata
import requests
import yaml
# ---------------------------------------------------------------------------
# Ollama configuration
# ---------------------------------------------------------------------------

OLLAMA_URL = "http://localhost:11434/api/generate"
MODEL      = "llama3"

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUTPUT_DIR = os.path.join(SCRIPT_DIR, "output")

# Fields kept in every output YAML (order matters for readability)
SCENARIO_FIELDS = (
    "test", "type", "statut_attendu", "campagne",
    "domaine", "sous_domaine", "periode",
    "artefact_teste", "operateur_mutation",
    "steps", "expected",
)

# Valid automation action verbs
AUTOMATION_ACTIONS = {
    "open", "fill", "click", "verify", "select",
    "submit", "check", "wait", "scroll",
}


# ---------------------------------------------------------------------------
# Document ingestion  (process documents only: PDF / DOCX / TXT / MD)
# ---------------------------------------------------------------------------

def extraire_texte_pdf(chemin: str) -> str:
    """Extract raw text from a PDF, then clean excessive whitespace."""
    texte = ""
    with fitz.open(chemin) as doc:
        for page in doc:
            texte += page.get_text()
    # Collapse runs of blank lines and trailing spaces
    texte = re.sub(r"[ \t]{2,}", " ", texte)
    texte = re.sub(r"\n{3,}", "\n\n", texte)
    return texte.strip()


def extraire_texte_docx(chemin: str) -> str:
    from docx import Document
    doc = Document(chemin)
    return "\n".join(p.text for p in doc.paragraphs if p.text.strip())


def charger_document(chemin: str) -> str:
    ext = os.path.splitext(chemin)[1].lower()
    if ext == ".pdf":
        return extraire_texte_pdf(chemin)
    if ext == ".docx":
        return extraire_texte_docx(chemin)
    # .txt / .md and anything else: read as plain text
    with open(chemin, "r", encoding="utf-8") as f:
        return f.read()


# ---------------------------------------------------------------------------
# Ollama API call
# ---------------------------------------------------------------------------

def appel_gemini(prompt: str, json_mode: bool = True) -> str:
    """Call Ollama. Same signature as the old Gemini function — no other code needs to change."""
    body = {
        "model": MODEL,
        "prompt": prompt,
        "stream": False,
        "options": {"temperature": 0.0},
    }
    if json_mode:
        body["format"] = "json"

    response = requests.post(
        OLLAMA_URL,
        headers={"Content-Type": "application/json"},
        json=body,
        timeout=None,
    )
    response.raise_for_status()
    data = response.json()
    try:
        return data["response"]
    except (KeyError, IndexError) as exc:
        raise ValueError(f"Unexpected Ollama response: {data}") from exc


# ---------------------------------------------------------------------------
# Prompt: Phase 0 — inventory all BPMN artifacts and classify them
# ---------------------------------------------------------------------------

PROMPT_INVENTAIRE = """You are a senior QA analyst applying formal mutation testing to a process.

Read the process document below and produce a complete inventory of ALL its artifacts,
typed according to their functional role. Then apply mutation operators to derive
additional non-passing test scenarios that are NOT covered by the BPMN decision branches alone.

ARTIFACT TYPES and their mutation operators:
| TYPE           | Description                              | Mutation operator → NP scenario produced     |
|----------------|------------------------------------------|----------------------------------------------|
| SAISIE         | Human form input / data entry            | Invalid or empty data → system rejects input |
| TELECHARGEMENT | File upload to the system                | Invalid/missing/corrupt file → upload fails  |
| VALIDATION     | System or human check/verification       | Check fails → process blocked at this step   |
| ACTION         | State mutation (create, update, notify)  | No specific mutation (no NP case)            |
| PASSERELLE_XOR | Exclusive gateway (yes/no decision)      | Each branch = 1 case (already in BPMN paths)|
| BOUCLE         | Loop back to a previous step             | Non-termination (loop never resolves)        |
| FIN_REJET      | Process ends in rejection/failure        | Must be reached by at least 1 case          |
| FIN_SUCCES     | Process ends in success                  | Must be reached by at least 1 case          |
| DEBUT          | Start event                              | No mutation                                  |

Rules:
- List EVERY artifact from the document with its TYPE.
- For each artifact that has a mutation operator, produce one NP scenario from it.
- These mutation scenarios are IN ADDITION to the BPMN path scenarios — they test what
  happens when an individual step/artifact fails, regardless of gateway branches.
- Use ONLY names and terms present in the document. Invent nothing.
- Do NOT produce a mutation scenario for ACTION or DEBUT or FIN_SUCCES artifacts.
- Do NOT duplicate a scenario that is already a gateway branch (PASSERELLE_XOR branches
  are covered by the main path analysis — do not repeat them here).
- If the document is in French, keep all text in French.

Output ONE valid JSON object, first char {{ last char }}, no text outside:

{{
  "process_name": "short process name from document",
  "domain": "business domain from document",
  "artifacts": [
    {{
      "id": "A1",
      "name": "artifact name as in document",
      "type": "SAISIE | TELECHARGEMENT | VALIDATION | ACTION | PASSERELLE_XOR | BOUCLE | FIN_REJET | FIN_SUCCES | DEBUT",
      "actor": "actor responsible (from document)",
      "mutation_scenario": {{
        "name": "short name of the NP scenario produced by the mutation",
        "type": "NP",
        "operator": "mutation operator applied",
        "expected_outcome": "exact failure outcome"
      }}
    }}
  ],
  "mutation_scenarios": [
    {{
      "id": 1,
      "artifact_id": "A1",
      "artifact_name": "artifact name",
      "artifact_type": "SAISIE",
      "operator": "Donnée invalide / vide",
      "name": "short NP scenario name",
      "type": "NP",
      "expected_outcome": "exact failure outcome from document context"
    }}
  ]
}}

Only include mutation_scenarios for artifacts with a mutation operator (SAISIE, TELECHARGEMENT,
VALIDATION, BOUCLE, FIN_REJET). Leave mutation_scenario null for ACTION, DEBUT, FIN_SUCCES.

DOCUMENT:
---
{document}
---"""


# ---------------------------------------------------------------------------
# Prompt: Phase 2 — generate steps for a MUTATION scenario
# ---------------------------------------------------------------------------

PROMPT_GENERATION_MUTATION = """You are a QA automation engineer. Generate a complete test case
for ONE specific mutation-based non-passing scenario.

IMPORTANT: Generate steps SPECIFIC to this mutation scenario only.
The steps must lead uniquely to the mutation being tested.
Do NOT reuse generic steps from other scenarios.

Process name   : {process_name}
Domain         : {domain}
Scenario name  : {scenario_name}
Type           : NP  (non-passing — tests failure of a specific artifact)
Artifact tested: {artifact_name} (type: {artifact_type})
Mutation operator: {operator}
Expected outcome : {expected_outcome}

This scenario tests what happens when the artifact '{artifact_name}' fails or receives
invalid input — it is NOT about a gateway branch decision. It tests the system's reaction
to a bad/missing/invalid input at a specific step.

Rules:
- Use ONLY information present in the document. Invent nothing.
- The steps must lead to the artifact that fails, apply the mutation, then verify the failure.
- Every step must use one of these automation verbs ONLY:
    open   -> {{ "action": "open",   "url": "https://{domain}.com/path-slug" }}
    fill   -> {{ "action": "fill",   "selector": "#slug", "value": "invalid value" }}
    click  -> {{ "action": "click",  "selector": "#slug" }}
    select -> {{ "action": "select", "selector": "#slug", "value": "option" }}
    verify -> {{ "action": "verify", "selector": ".message-error", "expected": "error text" }}
    check  -> {{ "action": "check",  "selector": "#slug" }}
    submit -> {{ "action": "submit", "selector": "#slug" }}
- For mutation scenarios, the final verify step MUST check an error/failure message.
- selector: snake_case CSS id from artifact label, prefixed with #
- If the document is in French, keep all text in French.

Output ONE valid JSON object, first char {{ last char }}, no text outside:

{{
  "filename": "short_slug",
  "test": "{process_name}",
  "type": "NP",
  "statut_attendu": "ECHEC",
  "campagne": "{process_name}",
  "domaine": "{domain}",
  "sous_domaine": "{scenario_name}",
  "periode": "J",
  "artefact_teste": "{artifact_name}",
  "operateur_mutation": "{operator}",
  "steps": [
    {{ "action": "open", "url": "https://{domain}.com/process-path" }},
    {{ "action": "fill", "selector": "#field", "value": "invalid or empty value" }},
    {{ "action": "click", "selector": "#submit" }},
    {{ "action": "verify", "selector": ".message-error", "expected": "error message from doc" }}
  ],
  "expected": "{expected_outcome}"
}}

FULL PROCESS DOCUMENT:
---
{document}
---"""

PROMPT_ANALYSE = """You are a senior QA analyst. Read the process document below and identify
ALL distinct test scenarios that exist in it.

A SCENARIO is one complete end-to-end execution path through the process that leads to a
distinct final outcome (success, rejection, cancellation, alternative branch, error, etc.).
A STEP is a single sequential action inside one scenario.
DO NOT create one scenario per step.

Rules:
- Count the scenarios by analysing every decision gateway and alternative branch in the document.
- Use ONLY names, labels, domains, and outcomes that appear in the document. Invent nothing.
- If the document is in French, keep all text in French.

Output ONE valid JSON object, first char {{ last char }}, no text outside:

{{
  "process_name": "short name of the process from the document",
  "domain": "business domain inferred from the document",
  "scenarios": [
    {{
      "id": 1,
      "name": "short descriptive name of this path (from the document)",
      "type": "P or NP",
      "expected_outcome": "exact final outcome phrase from the document"
    }}
  ]
}}

DOCUMENT:
---
{document}
---"""


# ---------------------------------------------------------------------------
# Prompt: Phase 2 — generate full test steps for ONE scenario
# ---------------------------------------------------------------------------

PROMPT_GENERATION_SCENARIO = """You are a QA automation engineer. Generate a complete test case
for ONE specific scenario of the process below.

IMPORTANT: You must generate steps SPECIFIC to this scenario only.
Do NOT reuse or copy steps from other scenarios. Each scenario has its own unique path.

Process name : {process_name}
Domain       : {domain}
Scenario name: {scenario_name}
Type         : {scenario_type}  (P = positive/success, NP = negative/failure)
Expected outcome: {expected_outcome}

Rules:
- Use ONLY information present in the document. Invent nothing.
- Every step must use one of these automation verbs ONLY:
    open   -> {{ "action": "open",   "url": "https://{domain}.com/path-from-document-or-slug" }}
    fill   -> {{ "action": "fill",   "selector": "#slug_from_label", "value": "explicit doc value" }}
    click  -> {{ "action": "click",  "selector": "#slug_from_label" }}
    select -> {{ "action": "select", "selector": "#slug_from_label", "value": "option" }}
    verify -> {{ "action": "verify", "selector": ".result",          "expected": "exact doc text" }}
    check  -> {{ "action": "check",  "selector": "#slug_from_label" }}
    wait   -> {{ "action": "wait",   "selector": "#slug_from_label" }}
    submit -> {{ "action": "submit", "selector": "#slug_from_label" }}
- selector: snake_case CSS id derived from the activity label, ASCII only, prefixed with #
- For verify steps use a class selector: ".message-success", ".message-error", etc.
- url: derive a short path slug from the process/screen name in the document
- value and expected: ONLY when the document explicitly states the text/value
- If the document is in French, keep all text in French.

Output ONE valid JSON object, first char {{ last char }}, no text outside:

{{
  "filename": "short_slug_for_this_scenario",
  "test": "{process_name}",
  "type": "{scenario_type}",
  "statut_attendu": "SUCCES or ECHEC",
  "campagne": "{process_name}",
  "domaine": "{domain}",
  "sous_domaine": "{scenario_name}",
  "periode": "J",
  "steps": [
    {{ "action": "open", "url": "https://{domain}.com/process-path" }},
    {{ "action": "fill", "selector": "#field_slug", "value": "value if stated in doc" }},
    {{ "action": "click", "selector": "#button_slug" }},
    {{ "action": "verify", "selector": ".result", "expected": "outcome from document" }}
  ],
  "expected": "{expected_outcome}"
}}

FULL PROCESS DOCUMENT:
---
{document}
---"""


# ---------------------------------------------------------------------------
# JSON parsing helpers
# ---------------------------------------------------------------------------

def nettoyer_reponse(texte: str) -> str:
    texte = texte.strip()
    texte = re.sub(r"^```(?:json)?\s*", "", texte, flags=re.IGNORECASE)
    texte = re.sub(r"\s*```\s*$", "", texte)
    # Strip anything before the first {
    idx = texte.find("{")
    if idx > 0:
        texte = texte[idx:]
    return texte.strip()


def equilibrer_accolades(fragment: str) -> str:
    """Close any unclosed brackets/braces (truncated response recovery)."""
    pile = []
    dans_chaine = echappe = False
    for ch in fragment:
        if dans_chaine:
            if echappe:
                echappe = False
            elif ch == "\\":
                echappe = True
            elif ch == '"':
                dans_chaine = False
            continue
        if ch == '"':
            dans_chaine = True
        elif ch == "{":
            pile.append("}")
        elif ch == "[":
            pile.append("]")
        elif ch in "}]" and pile and pile[-1] == ch:
            pile.pop()
    if dans_chaine:
        fragment += '"'
    fragment += "".join(reversed(pile))
    return fragment


def extraire_json(texte: str) -> dict | None:
    texte = nettoyer_reponse(texte)
    for candidat in (texte, equilibrer_accolades(texte)):
        try:
            data = json.loads(candidat)
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            continue
    return None


# ---------------------------------------------------------------------------
# Step normalisation (generic — no domain assumptions)
# ---------------------------------------------------------------------------

def slugify(text: str) -> str:
    slug = unicodedata.normalize("NFKD", str(text)).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "_", slug.lower()).strip("_")
    return slug[:50] or "scenario"


def label_to_selector(label: str) -> str:
    clean = re.sub(r"^\d+\.\s*", "", str(label)).strip()
    slug = slugify(clean)[:40].rstrip("_")
    return f"#{slug}" if slug else "#action"


def normaliser_action(raw: str) -> str:
    """Map any raw action value to a valid automation verb."""
    raw_l = raw.strip().lower()
    mapping = {
        "navigate": "open", "redirect": "open",
        "input": "fill",
        "validate": "verify", "assert": "verify",
        "confirm": "click", "submit": "click",
        "cancel": "click", "reject": "click",
        "store": "click", "execute": "click",
    }
    if raw_l in AUTOMATION_ACTIONS:
        return raw_l
    if raw_l in mapping:
        return mapping[raw_l]
    # Sentence: infer from keywords
    for kw, verb in (
        ("open", "open"), ("navigate", "open"), ("accede", "open"), ("acces", "open"),
        ("fill", "fill"), ("saisir", "fill"), ("entrer", "fill"), ("remplir", "fill"),
        ("select", "select"), ("choisir", "select"), ("selectionner", "select"),
        ("verify", "verify"), ("verif", "verify"), ("valider", "verify"), ("afficher", "verify"),
        ("check", "check"),
        ("wait", "wait"), ("attendre", "wait"),
        ("scroll", "scroll"),
        ("submit", "submit"), ("soumettre", "submit"), ("envoyer", "submit"),
        ("click", "click"), ("cliquer", "click"), ("appuyer", "click"),
    ):
        if kw in raw_l:
            return verb
    return "click"


def nettoyer_step(step: dict) -> dict | None:
    if not isinstance(step, dict):
        return None
    raw_action = str(step.get("action", "")).strip()
    if not raw_action:
        return None
    action = normaliser_action(raw_action)
    out = {"action": action}

    if action == "open":
        url = str(step.get("url", "")).strip()
        if not url:
            url = "/process"
        elif not url.startswith(("http", "/")):
            url = "/" + slugify(url)
        out["url"] = url

    elif action in ("fill", "click", "select", "submit", "check", "wait", "scroll"):
        selector = str(step.get("selector", "")).strip()
        out["selector"] = selector if selector else label_to_selector(raw_action)
        if action == "fill":
            value = str(step.get("value", "")).strip()
            if value:
                out["value"] = value[:100]
        if action == "select":
            value = str(step.get("value", "")).strip()
            if value:
                out["value"] = value

    elif action == "verify":
        selector = str(step.get("selector", "")).strip()
        out["selector"] = selector if selector else ".result"
        expected = (
            step.get("expected") or step.get("expected_result") or step.get("message") or ""
        )
        out["expected"] = str(expected).strip()[:200] if expected else ""

    return out


def normaliser_scenario(raw: dict, index: int) -> dict | None:
    if not isinstance(raw, dict):
        return None
    steps = [s for s in (nettoyer_step(s) for s in raw.get("steps", [])) if s]
    if not steps:
        return None
    expected = str(raw.get("expected", "")).strip()
    if not expected:
        return None

    sc_type = str(raw.get("type", "P")).strip().upper()
    if sc_type not in ("P", "NP"):
        sc_type = "P"
    statut = "SUCCES" if sc_type == "P" else "ECHEC"

    sous_domaine = str(raw.get("sous_domaine", f"Scenario_{index + 1}")).strip()
    # Always derive filename from sous_domaine + index to guarantee uniqueness.
    # Never trust Gemini's "filename" field — it often returns the same slug for
    # multiple scenarios, which causes duplicate filenames and identical SQL records.
    filename = slugify(sous_domaine) + f"_{index + 1}"

    return {
        "test":                str(raw.get("test", "Test")).strip(),
        "type":                sc_type,
        "statut_attendu":      statut,
        "campagne":            str(raw.get("campagne", raw.get("test", "Test"))).strip(),
        "domaine":             str(raw.get("domaine", "")).strip(),
        "sous_domaine":        sous_domaine,
        "periode":             str(raw.get("periode", "J")).strip() or "J",
        "artefact_teste":      str(raw.get("artefact_teste", "")).strip(),
        "operateur_mutation":  str(raw.get("operateur_mutation", "")).strip(),
        "steps":               steps,
        "expected":            expected,
        "_filename":           filename,
    }


def inventorier_artefacts(document: str) -> dict:
    """
    Phase 0: inventory all BPMN artifacts and derive mutation-based NP scenarios.
    Returns dict with process_name, domain, artifacts list, and mutation_scenarios list.
    """
    prompt = PROMPT_INVENTAIRE.format(document=document)
    reponse = appel_gemini(prompt, json_mode=True)
    data = extraire_json(reponse)

    if not data or not isinstance(data.get("mutation_scenarios"), list):
        print("  [WARN] Phase 0: could not parse artifact inventory. Skipping mutations.")
        return {"process_name": "", "domain": "", "artifacts": [], "mutation_scenarios": []}

    # Filter out any mutation scenario that has no name or expected_outcome
    valides = [
        m for m in data["mutation_scenarios"]
        if isinstance(m, dict)
        and str(m.get("name") or "").strip()
        and str(m.get("expected_outcome") or "").strip()
        and (m.get("artifact_type") or "") not in ("ACTION", "DEBUT", "FIN_SUCCES", "PASSERELLE_XOR")
    ]
    data["mutation_scenarios"] = valides

    nb = len(valides)
    pname = data.get("process_name", "")
    print(f"  Phase 0: {nb} mutation scenario(s) derived from artifact inventory for '{pname}'")
    return data


def generer_scenario_mutation(mutation_meta: dict, process_name: str,
                               domain: str, document: str) -> dict | None:
    """
    Generate full automation steps for ONE mutation-based NP scenario.
    """
    prompt = PROMPT_GENERATION_MUTATION.format(
        process_name=process_name,
        domain=domain,
        scenario_name=mutation_meta["name"],
        artifact_name=mutation_meta["artifact_name"],
        artifact_type=mutation_meta["artifact_type"],
        operator=mutation_meta["operator"],
        expected_outcome=mutation_meta["expected_outcome"],
        document=document,
    )
    reponse = appel_gemini(prompt, json_mode=True)
    data = extraire_json(reponse)

    if not data:
        print(f"    [WARN] Could not parse mutation scenario '{mutation_meta['name']}', retrying...")
        reponse = appel_gemini(prompt, json_mode=False)
        data = extraire_json(reponse)

    if not data:
        print(f"    [FAIL] Skipping mutation scenario '{mutation_meta['name']}'.")
        return None

    # Ensure metadata is present
    data.setdefault("test",              process_name)
    data.setdefault("campagne",          process_name)
    data.setdefault("domaine",           domain)
    data.setdefault("sous_domaine",      mutation_meta["name"])
    data.setdefault("type",              "NP")
    data.setdefault("statut_attendu",    "ECHEC")
    data.setdefault("artefact_teste",    mutation_meta.get("artifact_name", ""))
    data.setdefault("operateur_mutation", mutation_meta.get("operator", ""))
    data.setdefault("expected",          mutation_meta["expected_outcome"])
    # Force NP/ECHEC for mutation scenarios
    data["type"]           = "NP"
    data["statut_attendu"] = "ECHEC"

    return normaliser_scenario(data, mutation_meta.get("id", 0) + 1000)


# ---------------------------------------------------------------------------
# Core generation pipeline
# ---------------------------------------------------------------------------

def analyser_scenarios(document: str) -> list[dict]:
    """
    Phase 1: ask Gemini to enumerate the exact scenarios the process contains.
    Returns a list of {"id", "name", "type", "expected_outcome"} dicts,
    plus "process_name" and "domain" injected from the top-level response.
    """
    prompt = PROMPT_ANALYSE.format(document=document)
    reponse = appel_gemini(prompt, json_mode=True)
    data = extraire_json(reponse)

    if not data or not isinstance(data.get("scenarios"), list):
        raise ValueError(
            f"Phase 1 failed: could not parse scenario list.\nResponse:\n{reponse[:2000]}"
        )

    process_name = str(data.get("process_name", "Process")).strip()
    domain = str(data.get("domain", "")).strip()

    scenarios_meta = []
    for sc in data["scenarios"]:
        if not isinstance(sc, dict):
            continue
        scenarios_meta.append({
            "process_name":     process_name,
            "domain":           domain,
            "id":               sc.get("id", len(scenarios_meta) + 1),
            "name":             str(sc.get("name", f"Scenario_{len(scenarios_meta)+1}")).strip(),
            "type":             str(sc.get("type", "P")).strip().upper(),
            "expected_outcome": str(sc.get("expected_outcome", "")).strip(),
        })

    if not scenarios_meta:
        raise ValueError("Phase 1 returned an empty scenarios list.")

    print(f"  Phase 1: {len(scenarios_meta)} scenario(s) identified for '{process_name}'")
    return scenarios_meta


def generer_scenario(meta: dict, document: str) -> dict | None:
    """
    Phase 2: generate full automation steps for one scenario.
    Returns a normalised scenario dict, or None on failure.
    """
    prompt = PROMPT_GENERATION_SCENARIO.format(
        process_name=meta["process_name"],
        domain=meta["domain"],
        scenario_name=meta["name"],
        scenario_type=meta["type"],
        expected_outcome=meta["expected_outcome"],
        document=document,
    )
    reponse = appel_gemini(prompt, json_mode=True)
    data = extraire_json(reponse)

    if not data:
        print(f"    [WARN] Could not parse JSON for scenario '{meta['name']}', retrying...")
        reponse = appel_gemini(prompt, json_mode=False)
        data = extraire_json(reponse)

    if not data:
        print(f"    [FAIL] Skipping scenario '{meta['name']}' — no valid JSON after retry.")
        return None

    # Inject metadata in case the LLM forgot some fields
    data.setdefault("test",        meta["process_name"])
    data.setdefault("campagne",    meta["process_name"])
    data.setdefault("domaine",     meta["domain"])
    data.setdefault("sous_domaine", meta["name"])
    data.setdefault("type",        meta["type"])
    data.setdefault("expected",    meta["expected_outcome"])

    return normaliser_scenario(data, meta["id"] - 1)


def generer_cas_de_test(document: str) -> list[dict]:
    """
    Full pipeline:
      Phase 0 — inventory all BPMN artifacts → derive mutation-based NP scenarios
                 (tests that are hors-système: invalid input, failed validation, loop abandon)
      Phase 1 — enumerate the exact BPMN path scenarios (gateway branches, nominal, etc.)
      Phase 2 — generate automation steps for every scenario (paths + mutations)
    Returns list of normalised scenario dicts.
    """
    # ── Phase 0: artifact inventory + mutation scenario derivation ──────────
    print("   Phase 0: artifact inventory & mutation derivation...")
    inventaire = inventorier_artefacts(document)
    mutation_metas = inventaire.get("mutation_scenarios", [])
    # Carry process_name/domain from Phase 0 if available (Phase 1 will confirm)
    p0_process_name = inventaire.get("process_name", "")
    p0_domain       = inventaire.get("domain", "")

    # ── Phase 1: enumerate BPMN path scenarios ──────────────────────────────
    scenarios_meta = analyser_scenarios(document)
    nb_paths = len(scenarios_meta)

    # Use process_name/domain from Phase 1 (more reliable — full doc analysis)
    process_name = scenarios_meta[0]["process_name"] if scenarios_meta else p0_process_name
    domain       = scenarios_meta[0]["domain"]       if scenarios_meta else p0_domain

    # Inject process_name/domain into mutation metas
    for m in mutation_metas:
        m["process_name"] = process_name
        m["domain"]       = domain

    # ── Phase 2: generate steps for BPMN path scenarios ────────────────────
    scenarios = []
    for i, meta in enumerate(scenarios_meta, 1):
        print(f"  Phase 2 [{i}/{nb_paths}]: generating path scenario '{meta['name']}'...")
        sc = generer_scenario(meta, document)
        if sc:
            # Mark as bpmn-path scenario (no mutation fields)
            sc.setdefault("artefact_teste",    "")
            sc.setdefault("operateur_mutation", "Chemin nominal BPMN")
            scenarios.append(sc)
        else:
            print(f"    [WARN] Path scenario '{meta['name']}' could not be generated.")

    # ── Phase 2b: generate steps for mutation scenarios ─────────────────────
    nb_mut = len(mutation_metas)
    for i, mut in enumerate(mutation_metas, 1):
        print(f"  Phase 2b [{i}/{nb_mut}]: generating mutation scenario '{mut['name']}'...")
        sc = generer_scenario_mutation(mut, process_name, domain, document)
        if sc:
            scenarios.append(sc)
        else:
            print(f"    [WARN] Mutation scenario '{mut['name']}' could not be generated.")

    if not scenarios:
        raise ValueError("No scenarios could be generated.")

    nb_path_ok = sum(1 for s in scenarios if s.get("operateur_mutation") == "Chemin nominal BPMN"
                     or not str(s.get("operateur_mutation") or "").startswith("Chemin"))
    nb_mut_ok  = len(scenarios) - nb_paths
    print(f"  {len(scenarios)} total scenario(s): "
          f"{nb_paths} BPMN path(s) + {nb_mut} mutation(s) "
          f"({nb_mut_ok} mutation(s) successfully generated).")
    # Return artifacts alongside scenarios so callers don't need a global variable
    artifacts = inventaire.get("artifacts", [])
    return scenarios, artifacts


# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------

def sauvegarder_scenarios(scenarios: list[dict]) -> list[str]:
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    fichiers = []
    used_names: set[str] = set()

    for i, scenario in enumerate(scenarios):
        base = scenario.pop("_filename", f"scenario_{i + 1}")
        name = base
        counter = 2
        while name in used_names:
            name = f"{base}_{counter}"
            counter += 1
        used_names.add(name)

        path = os.path.join(OUTPUT_DIR, f"{name}.yaml")
        payload = {k: scenario[k] for k in SCENARIO_FIELDS if k in scenario}
        with open(path, "w", encoding="utf-8") as f:
            yaml.dump(
                payload,
                f,
                allow_unicode=True,
                sort_keys=False,
                default_flow_style=False,
                indent=2,
            )
        fichiers.append(path)
    return fichiers


def sauvegarder_reponse_debug(texte: str) -> str:
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    path = os.path.join(OUTPUT_DIR, "_debug_last_response.txt")
    with open(path, "w", encoding="utf-8") as f:
        f.write(texte)
    return path


def normaliser_nom_fichier(nom: str) -> str:
    sans_accent = unicodedata.normalize("NFKD", nom)
    sans_accent = "".join(c for c in sans_accent if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", sans_accent.lower())


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python holaa.py <process_file> [--debug]")
        print("Supported: .pdf  .docx  .txt  .md")
        print("  --debug : also save extracted text before sending to Gemini")
        sys.exit(1)

    debug = "--debug" in sys.argv
    fichier_input = sys.argv[1]

    # Fuzzy file lookup (accent/case-insensitive)
    if not os.path.exists(fichier_input):
        cle = normaliser_nom_fichier(os.path.splitext(os.path.basename(fichier_input))[0])
        for nom in os.listdir(SCRIPT_DIR):
            if normaliser_nom_fichier(os.path.splitext(nom)[0]) == cle:
                fichier_input = os.path.join(SCRIPT_DIR, nom)
                print(f"File found: {nom}")
                break
        else:
            print(f"Error: '{fichier_input}' not found.")
            sys.exit(1)

    # Step 1: ingest
    print(f"--- 1. INGESTION: {fichier_input} ---")
    try:
        texte = charger_document(fichier_input)
    except Exception as e:
        print(f"Read error: {e}")
        sys.exit(1)

    if not texte.strip():
        print("Error: document is empty or unreadable.")
        sys.exit(1)

    if debug:
        debug_txt = os.path.join(OUTPUT_DIR, "_extracted_text.txt")
        os.makedirs(OUTPUT_DIR, exist_ok=True)
        with open(debug_txt, "w", encoding="utf-8") as f:
            f.write(texte)
        print(f"Extracted text saved: {debug_txt}")
        print("\n=== EXTRACTED TEXT ===")
        print(texte[:3000], "..." if len(texte) > 3000 else "")
        print("=== END ===\n")

    # Step 2: generate
    print(f"--- 2. GENERATION  ---")
    try:
        scenarios = generer_cas_de_test(texte)
    except Exception as e:
        print(f"Generation error: {e}")
        sys.exit(1)

    # Step 3: export — one YAML file per scenario
    print(f"--- 3. EXPORT: {len(scenarios)} scenario(s) -> {OUTPUT_DIR}/ ---")
    fichiers = sauvegarder_scenarios(scenarios)
    for path in fichiers:
        print(f"  OK  {os.path.basename(path)}")
    print(f"\nDone: {len(fichiers)} YAML file(s) created.")
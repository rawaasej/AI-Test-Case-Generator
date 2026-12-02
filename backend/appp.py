# -*- coding: utf-8 -*-
"""
Flask API backend for the Test Case Generator UI.
Wraps hola.py and exposes endpoints for the frontend.
History is persisted in MySQL (WAMP).
"""
import os, io, json, yaml, tempfile, traceback
from datetime import datetime
from flask import Flask, request, jsonify, send_file
from flask_cors import CORS
import pymysql
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from holaaa import (
    charger_document, generer_cas_de_test, sauvegarder_scenarios,
    SCENARIO_FIELDS, OUTPUT_DIR, slugify,
)

app = Flask(__name__)
CORS(app)

# ── MySQL config (WAMP defaults) ─────────────────────────────────────────────
DB_HOST     = "localhost"
DB_PORT     = 3306
DB_USER     = "root"
DB_PASSWORD = ""          # change if your WAMP root has a password
DB_NAME     = "testcase_validator"

def get_db():
    return pymysql.connect(
        host=DB_HOST, port=DB_PORT, user=DB_USER,
        password=DB_PASSWORD, database=DB_NAME,
        charset="utf8mb4", cursorclass=pymysql.cursors.DictCursor,
        autocommit=True
    )

# ── In-memory session ─────────────────────────────────────────────────────────
_session_scenarios: list[dict] = []
_session_filenames: list[str]  = []
_session_artifacts: list[dict] = []


# ── POST /generate ────────────────────────────────────────────────────────────
@app.route("/generate", methods=["POST"])
def generate():
    global _session_scenarios, _session_filenames, _session_artifacts

    if "file" not in request.files:
        return jsonify({"error": "No file uploaded"}), 400
    f = request.files["file"]
    if not f.filename:
        return jsonify({"error": "Empty filename"}), 400

    suffix = os.path.splitext(f.filename)[1].lower()
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        f.save(tmp.name)
        tmp_path = tmp.name

    try:
        text = charger_document(tmp_path)
        if not text.strip():
            return jsonify({"error": "Document is empty or unreadable"}), 400

        scenarios, artifacts = generer_cas_de_test(text)
        saved_paths = sauvegarder_scenarios(scenarios)

        loaded = []
        for path in saved_paths:
            with open(path, encoding="utf-8") as fh:
                loaded.append(yaml.safe_load(fh))

        _session_scenarios = loaded
        _session_filenames = [os.path.splitext(os.path.basename(p))[0] for p in saved_paths]
        _session_artifacts = artifacts

        # ── Stats for the frontend ─────────────────────────────────────────
        nb_bpmn     = sum(1 for s in loaded if not s.get("operateur_mutation") or
                          s.get("operateur_mutation") == "Chemin nominal BPMN")
        nb_mutation = sum(1 for s in loaded if s.get("operateur_mutation") and
                          s.get("operateur_mutation") != "Chemin nominal BPMN")
        nb_p  = sum(1 for s in loaded if s.get("type") == "P")
        nb_np = sum(1 for s in loaded if s.get("type") == "NP")

        # ── Save to MySQL history ──────────────────────────────────────────
        entry_id = str(int(datetime.now().timestamp() * 1000))
        try:
            db = get_db()
            with db.cursor() as cur:
                cur.execute(
                    "INSERT INTO history (id, date, file_name, scenarios, filenames) "
                    "VALUES (%s, %s, %s, %s, %s)",
                    (
                        entry_id,
                        datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                        f.filename,
                        json.dumps(loaded, ensure_ascii=False),
                        json.dumps(_session_filenames),
                    )
                )
            db.close()
        except Exception as db_err:
            print(f"[DB WARNING] Could not save history: {db_err}")

        return jsonify({
            "count":              len(loaded),
            "count_bpmn_paths":   nb_bpmn,
            "count_mutations":    nb_mutation,
            "count_passants":     nb_p,
            "count_non_passants": nb_np,
            "scenarios":          loaded,
            "filenames":          _session_filenames,
            "history_id":         entry_id,
            "artifacts":          _session_artifacts,
        })

    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500
    finally:
        os.unlink(tmp_path)


# ── GET /scenarios ────────────────────────────────────────────────────────────
@app.route("/scenarios", methods=["GET"])
def get_scenarios():
    # Optional filter: ?type=P, ?type=NP, ?source=bpmn, ?source=mutation
    type_filter   = request.args.get("type", "").upper()
    source_filter = request.args.get("source", "").lower()

    result = list(zip(_session_scenarios, _session_filenames))

    if type_filter in ("P", "NP"):
        result = [(s, f) for s, f in result if s.get("type") == type_filter]

    if source_filter == "bpmn":
        result = [(s, f) for s, f in result
                  if not s.get("operateur_mutation") or
                  s.get("operateur_mutation") == "Chemin nominal BPMN"]
    elif source_filter == "mutation":
        result = [(s, f) for s, f in result
                  if s.get("operateur_mutation") and
                  s.get("operateur_mutation") != "Chemin nominal BPMN"]

    scenarios, filenames = zip(*result) if result else ([], [])
    return jsonify({"scenarios": list(scenarios), "filenames": list(filenames), "artifacts": _session_artifacts})


# ── PUT /scenarios/<idx> ──────────────────────────────────────────────────────
@app.route("/scenarios/<int:idx>", methods=["PUT"])
def update_scenario(idx: int):
    global _session_scenarios, _session_filenames

    data = request.get_json(force=True)
    if not data:
        return jsonify({"error": "No JSON body"}), 400

    # ── Resolve filename: prefer explicit filename in body, fall back to index ──
    fname = data.get("_filename") or data.get("filename")
    if not fname and 0 <= idx < len(_session_filenames):
        fname = _session_filenames[idx]
    if not fname:
        return jsonify({"error": "Cannot resolve filename — session may have expired. Please re-upload."}), 404

    # ── Update in-memory session if index is valid ─────────────────────────
    if 0 <= idx < len(_session_scenarios):
        sc = _session_scenarios[idx]
        for key in SCENARIO_FIELDS:
            if key in data:
                sc[key] = data[key]
        _session_scenarios[idx] = sc
    else:
        # Session lost (server restart) — reconstruct from sent data
        sc = {k: data[k] for k in SCENARIO_FIELDS if k in data}

    # ── Write YAML file ────────────────────────────────────────────────────
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    path = os.path.join(OUTPUT_DIR, f"{fname}.yaml")
    payload = {k: sc[k] for k in SCENARIO_FIELDS if k in sc}
    with open(path, "w", encoding="utf-8") as fh:
        yaml.dump(payload, fh, allow_unicode=True, sort_keys=False,
                  default_flow_style=False, indent=2)

    # ── Update history row if history_id provided ──────────────────────────
    history_id = data.get("history_id")
    if history_id:
        try:
            db = get_db()
            with db.cursor() as cur:
                cur.execute("SELECT scenarios, filenames FROM history WHERE id=%s", (history_id,))
                row = cur.fetchone()
                if not row:
                    print(f"[DB WARNING] history_id={history_id} not found — DB not updated")
                else:
                    scs  = json.loads(row["scenarios"])
                    fnms = json.loads(row["filenames"])

                    # Prefer matching by filename (robust to index drift between
                    # the frontend's view and the stored order). Fall back to idx.
                    target_idx = None
                    if fname in fnms:
                        target_idx = fnms.index(fname)
                    elif 0 <= idx < len(scs):
                        target_idx = idx

                    if target_idx is None:
                        print(f"[DB WARNING] Could not locate '{fname}' in history "
                              f"{history_id} (filenames={fnms}) — DB not updated")
                    else:
                        scs[target_idx] = sc
                        cur.execute("UPDATE history SET scenarios=%s WHERE id=%s",
                                    (json.dumps(scs, ensure_ascii=False), history_id))
                        print(f"[DB OK] history={history_id} idx={target_idx} "
                              f"file={fname} updated")
            db.close()
        except Exception as db_err:
            print(f"[DB WARNING] Could not update history: {db_err}")
    else:
        print("[DB WARNING] No history_id sent by frontend — MySQL history not updated "
              "(only the YAML file on disk was saved)")

    return jsonify({"ok": True, "scenario": sc, "file": os.path.basename(path)})


# ── DELETE /scenarios/<idx> ───────────────────────────────────────────────────
@app.route("/scenarios/<int:idx>", methods=["DELETE"])
def delete_scenario(idx: int):
    """
    Delete ONE scenario (BPMN path or mutation) from a result set.
    - Removes it from the in-memory session
    - Deletes its .yaml file from OUTPUT_DIR
    - If history_id is provided (query param), also removes it from that
      history entry's stored scenarios/filenames in MySQL
    """
    global _session_scenarios, _session_filenames

    # ── Resolve filename: prefer explicit query param, fall back to session index ──
    fname = request.args.get("filename", "").strip()
    if not fname and 0 <= idx < len(_session_filenames):
        fname = _session_filenames[idx]

    # ── Remove from in-memory session ───────────────────────────────────────
    if 0 <= idx < len(_session_scenarios):
        _session_scenarios.pop(idx)
    if 0 <= idx < len(_session_filenames):
        _session_filenames.pop(idx)

    # ── Delete the YAML file on disk ────────────────────────────────────────
    if fname:
        path = os.path.join(OUTPUT_DIR, f"{fname}.yaml")
        if os.path.exists(path):
            try:
                os.remove(path)
            except Exception as file_err:
                print(f"[WARNING] Could not delete file {path}: {file_err}")

    # ── Update history row if history_id provided ──────────────────────────
    history_id = request.args.get("history_id", "").strip()
    if history_id:
        try:
            db = get_db()
            with db.cursor() as cur:
                cur.execute("SELECT scenarios, filenames FROM history WHERE id=%s", (history_id,))
                row = cur.fetchone()
                if row:
                    scs   = json.loads(row["scenarios"])
                    fnms  = json.loads(row["filenames"])
                    if 0 <= idx < len(scs):
                        scs.pop(idx)
                    if 0 <= idx < len(fnms):
                        fnms.pop(idx)
                    cur.execute(
                        "UPDATE history SET scenarios=%s, filenames=%s WHERE id=%s",
                        (json.dumps(scs, ensure_ascii=False), json.dumps(fnms), history_id)
                    )
            db.close()
        except Exception as db_err:
            print(f"[DB WARNING] Could not update history after delete: {db_err}")

    return jsonify({"ok": True, "deleted_index": idx, "deleted_filename": fname or None})


# ── GET /history ──────────────────────────────────────────────────────────────
@app.route("/history", methods=["GET"])
def get_history():
    try:
        db = get_db()
        with db.cursor() as cur:
            cur.execute("SELECT id, date, file_name, scenarios, filenames "
                        "FROM history ORDER BY date DESC LIMIT 50")
            rows = cur.fetchall()
        db.close()
        result = []
        for r in rows:
            result.append({
                "id":        r["id"],
                "date":      r["date"].isoformat() if hasattr(r["date"], "isoformat") else str(r["date"]),
                "fileName":  r["file_name"],
                "scenarios": json.loads(r["scenarios"]),
                "filenames": json.loads(r["filenames"]),
            })
        return jsonify(result)
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


# ── GET /history/<id>/scenarios ───────────────────────────────────────────────
@app.route("/history/<entry_id>/scenarios", methods=["GET"])
def get_history_scenarios(entry_id: str):
    """
    Return the scenarios and filenames for ONE history entry directly from DB.
    Never reads the in-memory session — so it is always correct regardless of
    which process was imported last.
    """
    try:
        db = get_db()
        with db.cursor() as cur:
            cur.execute(
                "SELECT scenarios, filenames FROM history WHERE id=%s", (entry_id,)
            )
            row = cur.fetchone()
        db.close()
        if not row:
            return jsonify({"error": f"History entry '{entry_id}' not found"}), 404
        scenarios = json.loads(row["scenarios"])
        filenames = json.loads(row["filenames"])
        return jsonify({"scenarios": scenarios, "filenames": filenames, "artifacts": []})
    except Exception as e:
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


# ── DELETE /history/<id> ──────────────────────────────────────────────────────
@app.route("/history/<entry_id>", methods=["DELETE"])
def delete_history(entry_id: str):
    try:
        db = get_db()
        with db.cursor() as cur:
            cur.execute("DELETE FROM history WHERE id=%s", (entry_id,))
        db.close()
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ── GET /download/<idx> ───────────────────────────────────────────────────────
@app.route("/download/<int:idx>", methods=["GET"])
def download_scenario(idx: int):
    # Try index first, then fall back to ?filename= query param
    fname = None
    if 0 <= idx < len(_session_filenames):
        fname = _session_filenames[idx]
    if not fname:
        fname = request.args.get("filename", "").strip()
    if not fname:
        return jsonify({"error": "Index out of range — session may have expired. Please re-upload."}), 404
    path = os.path.join(OUTPUT_DIR, f"{fname}.yaml")
    if not os.path.exists(path):
        return jsonify({"error": f"File not found: {fname}.yaml"}), 404
    return send_file(path, as_attachment=True, download_name=f"{fname}.yaml", mimetype="text/yaml")


# ── GET /download-all ─────────────────────────────────────────────────────────
@app.route("/download-all", methods=["GET"])
def download_all():
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        if os.path.isdir(OUTPUT_DIR):
            for fname in sorted(os.listdir(OUTPUT_DIR)):
                if fname.endswith(".yaml"):
                    path = os.path.join(OUTPUT_DIR, fname)
                    zf.write(path, arcname=fname)
    buf.seek(0)
    return send_file(buf, as_attachment=True, download_name="test_cases.zip", mimetype="application/zip")


if __name__ == "__main__":
    app.run(debug=True, port=5000)
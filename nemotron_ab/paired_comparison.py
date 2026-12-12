"""Pair completed evaluations by immutable persona identity, using today's objective."""

from __future__ import annotations

import json
from statistics import fmean

from nemotron_ab import db
from nemotron_ab.report_synthesis import load_partial_eval_rows
from nemotron_ab.scoring import apply_scoring, metric_weights_for_payload


def compare_with_source(conn, payload: dict, current: list[dict]) -> dict | None:
    from pathlib import Path

    jid = payload.get("cohort_job_id")
    if not jid:
        return None
    source = db.fetch_job(conn, jid)
    stored = db.fetch_job_result(conn, jid)
    if not source or not stored:
        return None
    old = json.loads(source["payload_json"])
    previous = db.task_results(conn, jid)
    if not previous:
        previous = load_partial_eval_rows(Path(stored["partial_jsonl_path"]))
    lookup = {item["persona_id"]: item for item in previous if item.get("persona_id")}
    before = (old.get("text_a"), old.get("text_b"))
    after = (payload.get("text_a"), payload.get("text_b"))
    # A local image reference can be re-used for a different image. Compare text-only stimuli.
    textual = not any(p.get(k) for p in (old, payload) for k in ("image_a", "image_b"))
    swapped = textual and before != after and before == after[::-1]
    same = textual and (before == after or swapped) and old.get("context", "") == payload.get("context", "")
    weights = metric_weights_for_payload(payload)
    primary = payload.get("primary_metric", "weighted")
    pairs = []
    for row in current:
        prior = lookup.get(row["persona_id"])
        if not prior or not prior.get("scores"):
            continue
        scores = prior["scores"]
        if swapped:
            scores = {"A": scores["B"], "B": scores["A"]}
        try:
            pairs.append((apply_scoring({"scores": scores}, weights, primary), row))
        except (KeyError, TypeError, ValueError):
            continue
    if not pairs:
        return None

    def means(idx):
        return {arm: round(fmean(pair[idx]["primary_score"][arm] for pair in pairs), 4) for arm in ("A", "B")}

    return {
        "source_job_id": jid,
        "matched_count": len(pairs),
        "same_texts": same,
        "swapped": swapped,
        "source_evaluator": old.get("evaluator"),
        "current_evaluator": payload.get("evaluator"),
        "primary_metric": primary,
        "source_mean": means(0),
        "current_mean": means(1),
        "preference_agreement": round(fmean(a["winner"] == b["winner"] for a, b in pairs), 4) if same else None,
    }

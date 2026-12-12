"""Explore the same scored pairs under alternate objectives, without running evaluators."""

from __future__ import annotations

import json
import math
from pathlib import Path

from nemotron_ab import db
from nemotron_ab.persona_retrieval import age_to_bucket
from nemotron_ab.scoring import (
    DEFAULT_METRIC_WEIGHTS,
    METRIC_NAMES,
    aggregate_results,
    metric_weights_for_payload,
)
from scripts.ab_validator import identical_variants

_MISSING = "개별 평가 자료를 찾지 못해 저장된 통계만 표시합니다."
_INVALID = "개별 점수 또는 표본 수를 확인할 수 없어 저장된 통계만 표시합니다."


def _count(value: object) -> int:
    if type(value) is not int or value < 0:
        raise ValueError
    return value


def _validate_rows(rows: list[dict], campaign_id: str | None) -> list[dict]:
    """A partial, duplicate or mismatched export would bias all five comparisons."""
    pairs = []
    seen = set()
    for row in rows:
        if campaign_id and row.get("campaign_id", campaign_id) != campaign_id:
            raise ValueError
        pid = row["persona_id"]
        if type(pid) not in (str, int) or not str(pid).strip() or str(pid).strip() in seen:
            raise ValueError
        seen.add(str(pid).strip())
        age = _count(row["age"])
        bucket = age_to_bucket(age)
        if not bucket or row["bucket"] != bucket:
            raise ValueError
        scores = {}
        for arm in ("A", "B"):
            values = {name: row["scores"][arm][name] for name in DEFAULT_METRIC_WEIGHTS}
            if any(type(v) not in (int, float) or not 0 <= v <= 100 for v in values.values()):
                raise ValueError
            scores[arm] = values
        reason = row.get("reason")
        pairs.append(
            {
                "persona_id": pid,  # retained internally for deterministic bootstrap ordering
                "age": age,
                "bucket": bucket,
                "scores": scores,
                "reason": reason[:400] if isinstance(reason, str) else "",
            }
        )
    return pairs


def _build_statistics(document: dict, payload: dict, rows: list[dict], source: str) -> dict:
    section = document["report"]
    saved = section["overall"]
    flow = (document.get("funnel") or {}).get("flow", {})
    scored = _count(saved["count"])
    failed = _count(flow.get("failed_personas", 0))
    selected = _count(flow.get("selected_personas", scored + failed))
    requested = flow.get("requested_personas", payload.get("max_personas"))
    if requested is not None:
        requested = _count(requested)
    if not scored or scored != len(rows) or scored != _count(flow.get("scored_personas", scored)):
        raise ValueError
    if selected != scored + failed:
        raise ValueError

    campaign = document.get("campaign") or payload
    pairs = _validate_rows(rows, campaign.get("id"))
    original = section.get("primary_metric", payload.get("primary_metric", "weighted"))
    weights = metric_weights_for_payload(section if section.get("metric_weights") is not None else payload)
    if original not in METRIC_NAMES:
        raise ValueError
    # Historical exports sometimes call the text fields copy_a and copy_b.
    stimulus = {
        **campaign,
        **{
            f"text_{arm}": campaign.get(
                f"text_{arm}", campaign.get(f"copy_{arm}", payload.get(f"text_{arm}"))
            )
            for arm in ("a", "b")
        },
    }
    identical = identical_variants(stimulus)
    target = max(8, requested or selected)
    partial = bool(document.get("partial") or failed or scored < target)
    results = {}
    for goal in METRIC_NAMES:
        summary = aggregate_results(
            pairs,
            weights,
            primary_metric=goal,
            failed_count=failed,
            expected_count=target,
            identical=identical,
        )
        if partial and summary["final_winner"] != "inconclusive":
            summary.update(
                final_winner="inconclusive", decision_reason="일부 결과만 있어 최종 추천을 보류합니다."
            )
        results[goal] = {
            key: summary[key]
            for key in ("overall", "summary_by_bucket", "paired_interval", "final_winner", "decision_reason")
        }

    baseline = results[original]
    # Legacy float sums occasionally round the last reported decimal in the other direction.
    if "avg_score" in saved:
        for arm in ("A", "B"):
            if not math.isclose(
                saved["avg_score"][arm], baseline["overall"]["avg_score"][arm], abs_tol=0.00011
            ):
                raise ValueError
    for bucket, data in (section.get("summary_by_bucket") or {}).items():
        if _count(data["count"]) != baseline["summary_by_bucket"][bucket]["count"]:
            raise ValueError

    return {
        "available": True,
        "source": source,
        "original_goal": original,
        "requested": requested,
        "selected": selected,
        "scored": scored,
        "failed": failed,
        "partial": partial,
        "metric_means": {key: results[key]["overall"]["avg_score"] for key in weights},
        "metric_weights": weights,
        "objectives": results,
        "rows": [
            {
                "index": index,
                "age": row["age"],
                "bucket": row["bucket"],
                "scores": row["scores"],
                "reason": row["reason"],
            }
            for index, row in enumerate(pairs, 1)
        ],
    }


def report_statistics(conn: db.ConnectionLike, job_id: int) -> dict | None:
    job = db.fetch_job_with_result(conn, job_id)
    if not job or not job["report_json_path"]:
        return None
    try:
        document = json.loads(Path(job["report_json_path"]).read_text(encoding="utf-8"))
        payload = json.loads(job["payload_json"])
        rows = db.task_results(conn, job_id)
        source = "database"
        if not rows:
            source = "jsonl"
            if not job["result_partial_jsonl_path"]:
                return {"available": False, "reason": _MISSING}
            with Path(job["result_partial_jsonl_path"]).open(encoding="utf-8") as stream:
                # Never silently skip malformed records or mix sources.
                rows = [json.loads(line) for line in stream if line.strip()]
        if not rows:
            return {"available": False, "reason": _MISSING}
        return _build_statistics(document, payload, rows, source)
    except OSError:
        return {"available": False, "reason": _MISSING}
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return {"available": False, "reason": _INVALID}

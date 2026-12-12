"""Freeze the selected panel in job_tasks and publish only aggregate metadata."""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from pathlib import Path
from typing import Any

from nemotron_ab import db
from nemotron_ab.persona_retrieval import AGE_BUCKETS, age_to_bucket, bucket_query_age_bounds

Panel = list[dict[str, Any]]


def _dataset_version(directory: Path) -> str:
    try:
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        return str(manifest.get("built_at") or "unknown")
    except (OSError, ValueError, AttributeError):
        return "unknown"


def _fingerprint(rows: Panel) -> str:
    # Preserve order and all input values. Ignore only dict insertion order.
    raw = json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _snapshot(conn: db.ConnectionLike, source_id: int) -> tuple[dict, Panel]:
    source = db.fetch_job(conn, source_id)
    if not source or source["status"] != "completed":
        raise ValueError("완료한 작업의 표본만 재사용할 수 있습니다.")
    tasks = conn.execute(
        "SELECT payload_json FROM job_tasks WHERE job_id=? AND task_type='llm_score' ORDER BY id",
        (source_id,),
    ).fetchall()
    if not tasks:
        raise ValueError("원본 작업에 저장된 페르소나가 없습니다. 새 표본을 선택해 주세요.")
    try:
        config = json.loads(source["payload_json"])
        rows = [json.loads(task["payload_json"])["persona_row"] for task in tasks]
        if not isinstance(config, dict) or not isinstance(config.get("persona_filter"), dict):
            raise ValueError
        if not all(isinstance(row, dict) and age_to_bucket(int(row["age"])) for row in rows):
            raise ValueError
        fingerprint = config.get("cohort", {}).get("fingerprint")
        if fingerprint and _fingerprint(rows) != fingerprint:
            raise ValueError
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError) as exc:
        raise ValueError("원본 표본을 확인할 수 없습니다. 새 표본을 선택해 주세요.") from exc
    return config, rows


def prepare_reuse(conn: db.ConnectionLike, payload: dict[str, Any]) -> None:
    """Restore the source panel's sampling settings before accepting a new job."""
    source_id = payload.get("cohort_job_id")
    payload.pop("cohort", None)
    if source_id is None:
        return
    if not payload.get("use_llm_task_queue", True):
        raise ValueError("표본 재사용에는 페르소나별 평가 태스크 큐가 필요합니다.")
    source, rows = _snapshot(conn, int(source_id))
    payload.update(
        persona_filter=source["persona_filter"],
        seed=source.get("seed", 42),
        retrieval_k_per_bucket=source.get("retrieval_k_per_bucket", 80),
        sampling_mode=source.get("sampling_mode", "balanced"),
        max_personas=len(rows),
    )


def select_rows(conn: db.ConnectionLike, payload: dict[str, Any], max_personas: int) -> Panel:
    """Select once, or reuse all source task snapshots, including unscored rows."""
    source_id = payload.get("cohort_job_id")
    if source_id is not None:
        config, rows = _snapshot(conn, int(source_id))
        source = config.get("cohort", {})
        metadata = {
            k: source[k] for k in ("dataset_version", "population_basis", "population_counts") if k in source
        }
        metadata.setdefault("dataset_version", "unknown")
    else:
        from nemotron_ab.services import validator_runner

        payload.pop("cohort", None)
        rows = validator_runner._retrieve_filtered_personas(payload, max_personas=max_personas)
        metadata = payload.get("cohort", {})
        metadata["dataset_version"] = _dataset_version(validator_runner.ROOT_DIR / "persona_db")

    counts = Counter(age_to_bucket(int(row.get("age") or 0)) for row in rows)
    bounds = {b: bucket_query_age_bounds(b, payload.get("persona_filter", {})) for b in AGE_BUCKETS}
    payload["cohort"] = {
        **metadata,
        "source_job_id": source_id,
        "fingerprint": _fingerprint(rows),
        "size": len(rows),
        "sampling_mode": payload.get("sampling_mode", "balanced"),
        "age_counts": {b: counts[b] for b in AGE_BUCKETS},
        "age_ranges": {b: list(interval) for b, interval in bounds.items() if interval},
    }
    return rows

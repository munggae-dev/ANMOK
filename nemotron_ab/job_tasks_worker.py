"""LLM 호출 단위(job_tasks) 워커: 페르소나별 태스크 처리 후 집계."""
from __future__ import annotations

import json
import shutil
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Direct script execution requires repository path setup before these imports.
from nemotron_ab import cohorts, db, work_leases  # noqa: E402
from nemotron_ab.campaign_assets import normalize_job_payload_images  # noqa: E402
from nemotron_ab.langchain_eval import evaluate_persona_langchain  # noqa: E402
from nemotron_ab.llm_provider import resolve_llm_config  # noqa: E402
from nemotron_ab.llm_usage import build_job_llm_usage  # noqa: E402
from nemotron_ab.prompt_profile import (  # noqa: E402
    default_max_persona_chars,
    resolve_prompt_profile,
    truncate_persona_view,
)
from nemotron_ab.services.validator_runner import OUTPUT_BASE, _make_campaign_payload  # noqa: E402
from scripts import ab_validator as mv  # noqa: E402


def _job_dir(job_id: int) -> Path:
    return OUTPUT_BASE / f"job_{job_id}"


def _partial_path(job_id: int) -> Path:
    return _job_dir(job_id) / "partial.jsonl"


def purge_job_output_dir(job_id: int) -> None:
    """작업별 outputs/jobs/job_{id} 디렉터리를 제거합니다."""
    d = _job_dir(job_id)
    if d.is_dir():
        shutil.rmtree(d, ignore_errors=True)


def _finalize_llm_personas_and_tasks(conn, job_id: int, payload: dict[str, Any]) -> None:
    """상태가 preparing인 작업만: Chroma 검색 → llm_score 태스크 적재 → status=pending."""
    row = db.fetch_job(conn, job_id)
    if row is None or str(row["status"]) != "preparing":
        return

    max_personas = int(payload.get("max_personas") or 40)
    started = time.perf_counter()
    rows = cohorts.select_rows(conn, payload, max_personas)
    retrieval_sec = time.perf_counter() - started
    if not rows:
        db.fail_job(conn, job_id, "필터 조건에 맞는 페르소나를 찾지 못했습니다.")
        db.add_notification(
            conn,
            job_id,
            "error",
            f"작업 #{job_id} 실패",
            "필터 조건에 맞는 페르소나를 찾지 못했습니다.",
        )
        return

    campaign = _make_campaign_payload(job_id, payload)[0]
    if payload.get("evaluator") in ("laya", "openai_decisions"):
        # Validate the entire panel before the first billable request.
        cap = int(payload.get("max_persona_chars", 1500))
        for persona in rows:
            truncate_persona_view(dict(sorted(persona.items())), cap)
    _job_dir(job_id).mkdir(parents=True, exist_ok=True)
    p = _partial_path(job_id)
    if p.exists():
        p.unlink()
    # Publish the complete queue in one transaction, including the timing metadata.
    locked = conn.execute("UPDATE jobs SET status=status WHERE id=? AND status='preparing'", (job_id,))
    if not locked.rowcount:
        conn.rollback()
        return
    conn.executemany(
        "INSERT INTO job_tasks(job_id, task_type, payload_json, status) VALUES(?, 'llm_score', ?, 'pending')",
        [(job_id, json.dumps({"persona_row": row, "campaign": campaign}, ensure_ascii=False)) for row in rows],
    )
    payload.setdefault("_timing", {}).update(retrieval_sec=round(retrieval_sec, 3), ready_at=time.time())
    conn.execute(
        "UPDATE jobs SET payload_json=? WHERE id=?",
        (json.dumps(payload, ensure_ascii=False), job_id),
    )
    db.transition_job_status(conn, job_id, from_status="preparing", to_status="pending")

    db.add_notification(
        conn,
        job_id,
        "info",
        f"작업 #{job_id} 등록",
        f"평가 태스크 {len(rows)}건이 큐에 추가되었습니다.",
    )


def finalize_llm_enqueue_sync(job_id: int, title: str, payload: dict[str, Any]) -> None:
    """FastAPI BackgroundTasks용: 응답 반환 후 별도 연결로 준비 단계를 마친다."""
    conn = db.get_conn()
    db.init_db(conn)
    try:
        with work_leases.maintain(conn, job_id):
            _finalize_llm_personas_and_tasks(conn, job_id, payload)
    except ValueError as exc:
        conn.rollback()
        db.fail_job(conn, job_id, str(exc))
        db.add_notification(conn, job_id, "error", f"작업 #{job_id} 준비 실패", str(exc))
    except Exception:
        conn.rollback()
        db.fail_job(conn, job_id, "페르소나 평가 태스크 준비에 실패했습니다.")
        raise
    finally:
        conn.close()


def enqueue_job_with_llm_tasks(conn, title: str, payload: dict[str, Any]) -> int:
    """동기 등록 경로: 즉시 검색·태스크까지 완료한다."""
    job_id = db.enqueue_job(conn, title, payload, status="preparing")
    try:
        payload = normalize_job_payload_images(job_id, payload)
        db.update_job_payload(conn, job_id, payload)
    except Exception as e:  # noqa: BLE001
        db.fail_job(conn, job_id, str(e))
        raise
    _finalize_llm_personas_and_tasks(conn, job_id, payload)
    return job_id


def _run_llm_score(task_row, conn, payload) -> None:
    task_id = int(task_row["id"])
    job_id = int(task_row["job_id"])
    body = json.loads(task_row["payload_json"])
    persona_row = body["persona_row"]
    campaign = body["campaign"]


    persona = mv.normalize_persona_row(persona_row, fallback_id=f"task-{task_id}")
    if persona is None:
        db.fail_task(conn, task_id, "persona normalize failed")
        _maybe_finalize_job(conn, job_id)
        return

    evaluator = str(payload.get("evaluator", "laya"))
    mw = mv.metric_weights_for_payload(payload)
    seed = int(payload.get("seed", 42))
    llm_base_url = str(payload.get("llm_base_url") or "").strip() or None
    llm_model = str(payload.get("llm_model") or "").strip() or None
    image_max_dim_raw = payload.get("image_max_dim")
    image_max_dim: int | None = None
    if image_max_dim_raw is not None:
        try:
            image_max_dim = int(image_max_dim_raw)
        except (TypeError, ValueError):
            image_max_dim = None

    def _as_str_list(v: Any) -> list[str] | None:
        if v is None:
            return None
        if isinstance(v, (list, tuple)):
            return [str(x) for x in v]
        return None

    # prompt_profile 해석: compact 는 핵심 필드만 / reason 상한 / JSON 강제
    resolved = resolve_prompt_profile(
        payload.get("prompt_profile"),
        user_max_reason_chars=int(payload.get("max_reason_chars", 80)),
        user_response_format_json=bool(payload.get("response_format_json", False)),
        user_persona_fields=_as_str_list(payload.get("persona_fields_for_prompt")),
        user_persona_drop_fields=_as_str_list(payload.get("persona_drop_fields")),
    )
    persona_fields = resolved.persona_fields
    persona_drop_fields = resolved.persona_drop_fields
    max_reason = resolved.max_reason_chars
    response_format_json = resolved.response_format_json

    # 페르소나 JSON 길이 캡 (payload 우선, 미지정 시 환경 기본값)
    raw_persona_cap = payload.get("max_persona_chars")
    try:
        max_persona_chars = int(raw_persona_cap) if raw_persona_cap is not None else default_max_persona_chars()
    except (TypeError, ValueError):
        max_persona_chars = default_max_persona_chars()
    if max_persona_chars <= 0:
        max_persona_chars = default_max_persona_chars()

    max_attempts = int(payload.get("llm_retry_attempts", 3))
    infra_keywords = (
        "eof",
        "status code: 500",
        "status code: 502",
        "status code: 503",
        "status code: 504",
        "runner",
        "connection",
        "connection reset",
        "remote disconnected",
        "ggml",
        "timeout",
        "timed out",
    )

    r: dict[str, Any] | None = None
    usage: dict[str, int] = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    last_err: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            if evaluator == "mock":
                r = mv.evaluate_with_mock(persona, campaign, mw, seed=seed)
                score_a = mv.weighted_sum(r["scores"]["A"], mw)
                score_b = mv.weighted_sum(r["scores"]["B"], mw)
                r["weighted_score"] = {"A": score_a, "B": score_b}
                r["confidence"] = mv.confidence_from_margin(score_a, score_b)
            elif evaluator == "laya":
                from nemotron_ab.laya_eval import evaluate_persona_laya

                r, usage = evaluate_persona_laya(
                    persona=persona,
                    campaign=campaign,
                    metrics=mw,
                    max_reason_chars=max_reason,
                    max_persona_chars=max_persona_chars,
                )
            else:
                cfg = resolve_llm_config(base_url=llm_base_url, model=llm_model)
                r, usage = evaluate_persona_langchain(
                    persona=persona,
                    campaign=campaign,
                    metrics=mw,
                    max_reason_chars=max_reason,
                    llm_config=cfg,
                    image_max_dim=image_max_dim,
                    persona_fields=persona_fields,
                    persona_drop_fields=persona_drop_fields,
                    response_format_json=response_format_json,
                    max_persona_chars=max_persona_chars,
                )
            break
        except Exception as e:  # noqa: BLE001
            last_err = e
            if evaluator == "mock" or attempt >= max_attempts:
                break
            msg = str(e).lower()
            is_infra = any(k in msg for k in infra_keywords)
            delay = 5.0 if is_infra else 1.0
            print(
                f"[task-{task_id}] attempt {attempt}/{max_attempts} failed "
                f"({'infra' if is_infra else 'format'}): {e}; retry in {delay}s",
                flush=True,
            )
            time.sleep(delay)

    if r is None:
        db.fail_task(
            conn,
            task_id,
            f"attempts={max_attempts} last_err={last_err}",
        )
        _maybe_finalize_job(conn, job_id)
        return

    _store_score(conn, job_id, task_id, persona, campaign, r, usage, payload)
    _maybe_finalize_job(conn, job_id)


def _store_score(conn, job_id, task_id, persona, campaign, r, usage, payload):
    r = mv.apply_scoring(r, mv.metric_weights_for_payload(payload), payload.get("primary_metric", "weighted"))
    out = {
        "campaign_id": campaign["id"],
        "persona_id": persona.persona_id,
        "age": persona.age,
        "bucket": persona.bucket,
        "winner": r["winner"],
        "scores": r["scores"],
        "weighted_score": r["weighted_score"],
        "primary_score": r["primary_score"],
        "confidence": r["confidence"],
        "reason": r["reason"],
        "tokens": usage,
    }
    if "engine" in r:
        out["engine"] = r["engine"]
    db.complete_task(
        conn,
        task_id,
        prompt_tokens=int(usage.get("prompt_tokens", 0)),
        completion_tokens=int(usage.get("completion_tokens", 0)),
        total_tokens=int(usage.get("total_tokens", 0)),
        result=out,
    )


def _run_decisions(tasks, conn, payload):
    from nemotron_ab.job_credentials import load_job_key
    from nemotron_ab.openai_decisions import MAX_CONCURRENCY, evaluate_decisions_batch

    job_id = int(tasks[0]["job_id"])
    started = time.time()
    try:
        key = load_job_key(conn, job_id)
        campaign = _make_campaign_payload(job_id, payload)[0]
        personas = {}
        for task in tasks:
            tid = int(task["id"])
            row = json.loads(task["payload_json"])["persona_row"]
            persona = mv.normalize_persona_row(row, fallback_id=f"task-{tid}")
            if persona is None:
                db.fail_task(conn, tid, "persona normalize failed")
            else:
                personas[tid] = persona
        resolved = resolve_prompt_profile(
            payload.get("prompt_profile"), user_max_reason_chars=int(payload.get("max_reason_chars", 80)),
        )
        results = evaluate_decisions_batch(
            personas, campaign, mv.metric_weights_for_payload(payload), resolved.max_reason_chars,
            int(payload.get("max_persona_chars", 1500)), key,
            payload.get("eval_concurrency", MAX_CONCURRENCY),
            record=lambda *args: db.record_decision(conn, *args),
        )
        # Network threads never touch the DB or JSONL. Only this coordinator writes.
        for tid, result, error in results:
            if error:
                db.fail_task(conn, tid, error)
            else:
                _store_score(conn, job_id, tid, personas[tid], campaign, *result, payload)
    except Exception:
        # No raw exceptions, provider data or credentials in job errors.
        conn.rollback()
        conn.execute(
            "UPDATE decision_calls SET status='unknown' WHERE status='sending' AND "
            "task_id IN (SELECT id FROM job_tasks WHERE job_id=?)", (job_id,),
        )
        conn.execute(
            "UPDATE job_tasks SET status='failed', finished_at=CURRENT_TIMESTAMP, "
            "error_message='OpenAI Decisions 평가 처리 실패' WHERE job_id=? AND status='running'",
            (job_id,),
        )
        conn.commit()
    _maybe_finalize_job(conn, job_id, evaluation_started=started)


def _persist_aggregated_report(
    conn,
    job_id: int,
    payload: dict[str, Any],
    campaign: dict[str, Any],
    rows_for_agg: list[dict[str, Any]],
    failed: int,
    evaluation_started: float | None = None,
) -> dict[str, Any]:
    """partial 결과를 집계해 리포트 파일·job_results·jobs 완료 상태를 기록합니다."""
    mw = mv.metric_weights_for_payload(payload)
    t0 = time.perf_counter()
    from nemotron_ab.paired_comparison import compare_with_source

    target = max(8, int(payload.get("max_personas") or len(rows_for_agg)))
    report = mv.aggregate_results(
        rows_for_agg, metric_weights=mw, primary_metric=payload.get("primary_metric", "weighted"),
        failed_count=failed, expected_count=target, identical=mv.identical_variants(campaign),
    )
    comparison = compare_with_source(conn, payload, rows_for_agg)
    partial = bool(failed or len(rows_for_agg) < target)
    elapsed = time.perf_counter() - t0
    total_tasks = len(rows_for_agg) + int(failed)
    funnel = {
        "persona_filter": payload.get("persona_filter", {}),
        "flow": {
            "requested_personas": target,
            "selected_personas": total_tasks,
            "scored_personas": len(rows_for_agg),
            "failed_personas": int(failed),
        },
    }
    eval_tokens = db.job_token_totals(conn, job_id)
    token_totals = build_job_llm_usage(eval_tokens)
    report_obj = {
        "campaign": campaign,
        "cohort": payload.get("cohort"),
        "comparison": comparison,
        "partial": partial,
        "profile": payload.get("profile", "small"),
        "seed": int(payload.get("seed", 42)),
        "warnings": ([f"failed_llm_tasks={failed}"] if failed else []),
        "runtime": {
            "elapsed_sec": elapsed,
            "peak_memory_mb": 0.0,
        },
        "tokens": token_totals,
        "funnel": funnel,
        "report": report,
    }
    if partial:
        report_obj["warnings"].append(report["decision_reason"])
    timing = payload.get("_timing", {})
    now = time.time()
    runtime = report_obj["runtime"]
    if "accepted_at" in timing:
        runtime["total_sec"] = round(max(0, now - timing["accepted_at"]), 3)
    if "retrieval_sec" in timing:
        runtime["retrieval_sec"] = timing["retrieval_sec"]
    evaluation_started = timing.get("started_at", evaluation_started)
    if evaluation_started and "ready_at" in timing:
        runtime["queue_sec"] = round(max(0, evaluation_started - timing["ready_at"]), 3)
        runtime["evaluation_sec"] = round(max(0, now - evaluation_started - elapsed), 3)
    if payload.get("evaluator") == "laya":
        from nemotron_ab.laya_eval import MODEL_ID, SCORE_NOTE

        engine = rows_for_agg[0].get("engine", {}) if rows_for_agg else {}
        report_obj["evaluation_engine"] = {
            "name": "laya", "model": MODEL_ID, "score_note": SCORE_NOTE,
            "device": engine.get("device"), "dtype": engine.get("dtype"),
            "revision": engine.get("revision"),
        }
        report_obj["warnings"].append(SCORE_NOTE)

    if payload.get("evaluator") == "openai_decisions":
        report_obj["evaluation_engine"] = rows_for_agg[0]["engine"]

    out_dir = _job_dir(job_id) / "result"
    out_dir.mkdir(parents=True, exist_ok=True)
    report_json = out_dir / f"job_{job_id}.report.json"
    partial_jsonl = out_dir / f"job_{job_id}.partial.jsonl"
    mv.write_json(report_json, report_obj)
    mv.write_text_report(
        out_dir / f"job_{job_id}.report.md",
        campaign=campaign,
        report=report,
        warnings=report_obj["warnings"],
        runtime=report_obj["runtime"],
        tokens=token_totals,
    )
    # Files are exports only. Never merge stale or uncommitted append-only lines.
    serialized = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows_for_agg)
    partial_jsonl.write_text(serialized, encoding="utf-8")
    _partial_path(job_id).write_text(serialized, encoding="utf-8")

    summary = {
        "final_winner": report["final_winner"],
        "primary_metric": report["primary_metric"],
        "partial": partial,
        "cohort": payload.get("cohort"),
        "decision_reason": report["decision_reason"],
        "paired_interval": report["paired_interval"],
        "overall": report["overall"],
        "key_reasons": report["key_reasons"],
        "runtime": report_obj["runtime"],
        "tokens": token_totals,
        "funnel": funnel,
    }
    db.complete_job(
        conn,
        job_id,
        report_json_path=str(report_json),
        partial_jsonl_path=str(partial_jsonl),
        summary=summary,
    )
    return summary


def _maybe_finalize_job(conn, job_id: int, *, evaluation_started: float | None = None) -> None:
    counts = db.job_task_status_counts(conn, job_id)
    if counts["pending"] or counts["running"]:
        return

    # A GET recovery check and the last worker can both observe zero remaining
    # tasks. Hold the job's write lock until complete_job/fail_job commits.
    locked = conn.execute(
        "UPDATE jobs SET status=status WHERE id=? AND status IN ('pending','running')", (job_id,)
    )
    if not locked.rowcount:
        conn.rollback()
        return
    failed = counts["failed"]
    job = db.fetch_job(conn, job_id)
    payload = json.loads(job["payload_json"])
    campaign = _make_campaign_payload(job_id, payload)[0]
    rows_for_agg = db.task_results(conn, job_id)
    if counts["completed"] != len(rows_for_agg):
        message = "완료된 태스크와 저장된 평가 수가 달라 집계를 중단했습니다."
        db.fail_job(conn, job_id, message)
        db.add_notification(conn, job_id, "error", f"작업 #{job_id} 집계 실패", message)
        return

    if not rows_for_agg:
        last_err = db.latest_failed_task_error(conn, job_id)
        base_msg = f"집계할 결과가 없습니다(failed_tasks={failed})."
        job_msg = f"{base_msg} 마지막 오류: {last_err}" if last_err else base_msg
        notif_msg = (
            f"집계할 유효한 페르소나 결과가 없습니다. 마지막 오류: {last_err}"
            if last_err
            else "집계할 유효한 페르소나 결과가 없습니다."
        )
        db.fail_job(conn, job_id, job_msg)
        db.add_notification(
            conn,
            job_id,
            "error",
            f"작업 #{job_id} 실패",
            notif_msg,
        )
        return

    summary = _persist_aggregated_report(conn, job_id, payload, campaign, rows_for_agg, failed, evaluation_started)
    db.add_notification(
        conn,
        job_id,
        "warning" if summary["partial"] else "success",
        f"작업 #{job_id} 부분 완료" if summary["partial"] else f"작업 #{job_id} 완료",
        summary["decision_reason"],
    )


def try_finalize_job(conn, job_id: int) -> None:
    """외부에서 호출 가능한 finalize 트리거. 진행 중인 태스크가 남아 있으면 no-op."""
    _maybe_finalize_job(conn, job_id)


def process_one_task(conn) -> int | None:
    """Claim a Decisions batch or one ordinary task and return its first ID."""
    batch = db.claim_task_batch(conn)
    if batch is None:
        return None
    tasks, payload = batch
    task = tasks[0]
    job_id, task_id = int(task["job_id"]), int(task["id"])
    with work_leases.maintain(conn, job_id, task_id):
        if payload.get("evaluator") == "openai_decisions":
            _run_decisions(tasks, conn, payload)
        elif task["task_type"] == "llm_score":
            try:
                _run_llm_score(task, conn, payload)
            except Exception:
                conn.rollback()
                db.fail_task(conn, task_id, "평가 결과 저장에 실패했습니다.")
                _maybe_finalize_job(conn, job_id)
        else:
            db.fail_task(conn, task_id, "unknown task type")
            _maybe_finalize_job(conn, job_id)
    return task_id

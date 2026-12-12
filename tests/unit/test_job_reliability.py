"""Failure and replay regressions for the API/worker boundary."""

import json
import time
from unittest.mock import patch

import httpx
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from backend.routers.jobs import get_job
from backend.schemas.jobs import JobCreate
from backend.services.job_payload import payload_from_create
from backend.services.job_progress import compute_job_progress
from nemotron_ab import cohorts, db, queue_worker, work_leases
from nemotron_ab import job_tasks_worker as worker
from nemotron_ab.job_credentials import seal_key
from nemotron_ab.prompt_profile import truncate_persona_view
from nemotron_ab.services import validator_runner


@pytest.fixture()
def queue(fresh_conn, monkeypatch, tmp_path):
    monkeypatch.setattr(worker, "OUTPUT_BASE", tmp_path / "results")
    rows = [{"age": 21+i, "uuid": f"p{i}"} for i in range(8)]
    monkeypatch.setattr(validator_runner, "_retrieve_filtered_personas", lambda *a, **kw: rows)
    return fresh_conn


def prepare(conn, **kwargs):
    data = dict(evaluator="openai_decisions", persona_filter={}, text_a="A", text_b="B", max_personas=8)
    data.update(kwargs)
    p = payload_from_create(JobCreate(**data))
    cohorts.prepare_reuse(conn, p)
    key = seal_key("test-only") if p["evaluator"] == "openai_decisions" else None
    jid = db.enqueue_job(conn, "sample", p, status="preparing", sealed_key=key)
    worker.finalize_llm_enqueue_sync(jid, "sample", p)
    return jid


def test_length_limit_terminates_preserving_required_schema():
    with pytest.raises(ValueError, match="max_persona_chars"):
        truncate_persona_view({f"mandatory_field_{i}": "한글" for i in range(20)}, 200)
    with pytest.raises(ValueError):
        truncate_persona_view({"field": "abcdef"}, 10, suffix="long suffix")


def test_no_winner_with_partial_or_orphaned_files(queue):
    jid = prepare(queue, eval_concurrency=1)
    calls = []

    def limited(self, url, *, headers, json):
        calls.append(url)
        if len(calls) > 2:
            return httpx.Response(429)
        return httpx.Response(200, json={
            "answers": [
                {"name": q["name"], "type": "predicate", "probability": 0.25 * len(calls)}
                for q in json["questions"]
            ],
            "usage": {"input_tokens": 10, "output_tokens": 0, "total_tokens": 10},
        })

    worker._partial_path(jid).write_text('{"persona_id":"ghost"}\n')
    with patch.object(httpx.Client, "post", limited):
        worker.process_one_task(queue)
    job = get_job(jid)
    assert job["report_summary"]["partial"] is True
    assert job["report_summary"]["final_winner"] == "inconclusive"
    assert job["progress"]["label"] == "부분 완료"
    assert job["tokens"]["http_unsent"] == 13
    assert job["tokens"]["http_attempted"] == 3
    assert "ghost" not in worker._partial_path(jid).read_text()
    assert len(db.task_results(queue, jid)) == 1
    assert not queue.execute("SELECT 1 FROM notifications WHERE type='success'").fetchone()


def test_recovery_fences_paid_tasks_without_replay(queue):
    jid = prepare(queue)
    tasks, _ = db.claim_task_batch(queue)
    db.record_decision(queue, tasks[0]["id"], "A", "sending")
    assert work_leases.recover_expired(queue) == 0
    fresh = db.get_conn()
    try:
        assert work_leases.recover_expired(fresh, now=time.time()+work_leases.TTL+5) == 1
        assert work_leases.recover_expired(fresh) == 0
        assert queue_worker.run_worker_tick(fresh) == 0
        assert db.fetch_job(fresh, jid)["status"] == "failed"
        assert db.job_task_status_counts(fresh, jid)["failed"] == 8
        tokens = db.job_token_totals(fresh, jid)
        assert tokens["http_unknown"] == 1 and tokens["http_unsent"] == 15
        assert fresh.execute("SELECT COUNT(*) FROM job_credentials").fetchone()[0] == 0
        db.complete_task(queue, tasks[0]["id"], result={"late": True})
        assert db.task_results(queue, jid) == []
        db.delete_job(fresh, jid)
        assert not fresh.execute("SELECT 1 FROM decision_calls").fetchone()
    finally:
        fresh.close()


def test_legacy_expired_job_cannot_be_overwritten(queue):
    jid = db.enqueue_job(queue, "legacy", {"evaluator": "mock"})

    def late(**kwargs):
        work_leases.recover_expired(queue, now=time.time()+work_leases.TTL+5)
        return "file", "partial", {"final_winner": "A"}

    with patch.object(queue_worker, "run_validator", late):
        queue_worker.process_one_job(queue)
    assert db.fetch_job(queue, jid)["status"] == "failed"
    assert db.fetch_job_result(queue, jid) is None


def test_atomic_task_score_and_rollback(queue):
    jid = prepare(queue, evaluator="mock")
    queue.execute("""
        CREATE TRIGGER reject_scores BEFORE INSERT ON task_scores
        BEGIN SELECT RAISE(ABORT,'write failed'); END;
    """)
    for _ in range(8):
        worker.process_one_task(queue)
    assert db.fetch_job(queue, jid)["status"] == "failed"
    assert db.task_results(queue, jid) == []
    assert db.job_task_status_counts(queue, jid)["failed"] == 8
    assert db.fetch_job_result(queue, jid) is None


@pytest.mark.parametrize("mode", ["timeout", "unauthorized", "bad-request"])
def test_one_request_on_initial_provider_error(queue, mode):
    jid = prepare(queue)
    with patch.object(httpx.Client, "post") as post:
        if mode == "timeout":
            post.side_effect = httpx.ReadTimeout("timeout")
        else:
            post.return_value = httpx.Response(401 if mode == "unauthorized" else 400)
        worker.process_one_task(queue)
    assert post.call_count == 1
    totals = db.job_token_totals(queue, jid)
    assert totals["http_unknown"] == int(mode == "timeout")
    assert totals["http_unsent"] == 15
    assert db.fetch_job(queue, jid)["status"] == "failed"


def test_undispatched_job_reports_zero_attempts(queue):
    jid = prepare(queue)
    queue.execute("DELETE FROM job_credentials")
    queue.commit()
    worker.process_one_task(queue)
    assert db.job_token_totals(queue, jid)["http_unsent"] == 16
    assert db.job_token_totals(queue, jid)["http_attempted"] == 0


def test_same_sample_swapped_content_and_independent_exports(queue):
    jid = prepare(queue, evaluator="mock")
    queue_worker.run_worker_tick(queue, 8, task_parallelism=2)
    new = prepare(queue, evaluator="mock", cohort_job_id=jid, text_a="B", text_b="A", primary_metric="trust")
    queue_worker.run_worker_tick(queue, 8, task_parallelism=2)
    from pathlib import Path

    report = json.loads(Path(db.fetch_job_result(queue, new)["report_json_path"]).read_text())
    comparison = report["comparison"]
    assert comparison["matched_count"] == 8 and comparison["swapped"]
    assert comparison["preference_agreement"] == 1
    assert comparison["current_mean"] == comparison["source_mean"]
    db.delete_job(queue, jid)
    assert len(db.task_results(queue, new)) == 8


def test_finished_progress_and_payload_validation():
    progress = compute_job_progress(
        "completed", "2026-11-16 16:48:35", "2026-11-16 16:48:25",
        {"total": 24, "completed": 24}, finished_at="2026-11-16 16:48:41",
    )
    assert (progress["elapsed_sec"], progress["elapsed_since_created_sec"]) == (6, 16)
    with pytest.raises(HTTPException):
        payload_from_create(JobCreate(text_a="같음 ", text_b="같음", persona_filter={}))
    with pytest.raises(ValidationError):
        JobCreate(persona_filter={}, metric_weights={"trust": -1})
    p = payload_from_create(JobCreate(evaluator="mock", use_llm_task_queue=False, persona_filter={}))
    assert p["use_llm_task_queue"] is False


def test_migration_of_unowned_work_and_grace_period(queue):
    jid = prepare(queue)
    db.claim_task_batch(queue)
    queue.execute("DELETE FROM work_leases")
    queue.commit()
    now = time.time()
    assert work_leases.recover_expired(queue, now=now) == 0
    assert db.fetch_job(queue, jid)["status"] == "running"
    assert work_leases.recover_expired(queue, now=now + work_leases.TTL + 1) == 1
    assert db.fetch_job(queue, jid)["status"] == "failed"
    assert not queue.execute("SELECT 1 FROM job_credentials").fetchone()


def test_expired_preparation_cannot_publish_late_results(queue):
    jid = db.enqueue_job(queue, "delayed", {}, status="preparing", sealed_key=seal_key("test-only"))
    work_leases.recover_expired(queue, now=time.time() + work_leases.TTL + 1)
    worker.finalize_llm_enqueue_sync(jid, "delayed", {})
    assert db.fetch_job(queue, jid)["status"] == "failed"
    assert not db.job_has_tasks(queue, jid)
    assert not queue.execute("SELECT 1 FROM job_credentials").fetchone()

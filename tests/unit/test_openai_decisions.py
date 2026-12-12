"""Exercise credential handoff from a real API request to an isolated worker."""

import asyncio
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from backend.main import JobCreate, app
from nemotron_ab import db, job_tasks_worker
from nemotron_ab.services import validator_runner


@pytest.mark.parametrize("provider_status", [200, 401])
def test_decisions_job_lifecycle(fresh_conn, monkeypatch, tmp_path, provider_status):
    monkeypatch.setattr(job_tasks_worker, "OUTPUT_BASE", tmp_path / "results")
    monkeypatch.setattr(validator_runner, "_retrieve_filtered_personas", lambda *a, **kw: [{"age": 32}])
    key = "test-only-decisions-credential"
    calls = []

    def provider_post(self, url, *, headers, json):
        assert url == "https://api.openai.com/v1/decisions"
        assert headers == {"Authorization": f"Bearer {key}"}
        calls.append(json)
        if provider_status != 200:
            return httpx.Response(provider_status, text=f"Invalid credential: {key}")
        return httpx.Response(
            200,
            json={
                "answers": [
                    {"name": q["name"], "type": "predicate", "probability": 0.75 if len(calls) == 1 else 0.5}
                    for q in json["questions"]
                ],
                "usage": {"input_tokens": 20, "output_tokens": 0, "total_tokens": 20},
            },
        )

    monkeypatch.setattr(httpx.Client, "post", provider_post)

    async def submit():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            body = {
                "text_a": "첫 문구",
                "text_b": "둘째 문구",
                "persona_filter": {},
                "evaluator": "openai_decisions",
                "eval_concurrency": 1,
                "llm_base_url": "https://example.invalid/",
            }
            assert (await client.post("/jobs", json=body)).status_code == 400
            headers = {"X-OpenAI-API-Key": key}
            assert (
                await client.post("/jobs", headers=headers, json={**body, "use_llm_task_queue": False})
            ).status_code == 400
            assert (
                await client.post(
                    "/jobs",
                    headers=headers,
                    json={**body, "image_a": {"type": "url", "value": "https://example.invalid/a.png"}},
                )
            ).status_code == 400
            result = await client.post("/jobs", headers=headers, json=body)
            assert result.status_code == 201
            job_id = result.json()["id"]
            assert key not in (await client.get(f"/jobs/{job_id}")).text
            assert (await client.post(f"/jobs/{job_id}/clone", json={})).status_code == 400
            return job_id

    job_id = asyncio.run(submit())
    assert key not in "\n".join(fresh_conn.iterdump())
    assert fresh_conn.execute("SELECT count(*) FROM job_credentials").fetchone()[0] == 1
    assert job_tasks_worker.process_one_task(fresh_conn)
    job = db.fetch_job(fresh_conn, job_id)
    if provider_status == 200:
        assert job["status"] == "completed"
        assert len(calls) == 2
        path = tmp_path / f"results/job_{job_id}/result/job_{job_id}.report.json"
        report = json.loads(path.read_text())
        assert report["evaluation_engine"]["name"] == "openai_decisions"
        assert report["report"]["final_winner"] == "inconclusive"  # only one of 24 scores
        assert report["report"]["overall"]["win_rate"]["A"] == 1.0
        assert db.job_token_totals(fresh_conn, job_id)["total_tokens"] == 40
    else:
        assert len(calls) == 1
        assert job["status"] == "failed" and "HTTP 401" in job["error_message"]
    assert fresh_conn.execute("SELECT count(*) FROM job_credentials").fetchone()[0] == 0
    assert key not in "\n".join(fresh_conn.iterdump())


def test_decisions_concurrency_limits():
    from pydantic import ValidationError

    assert JobCreate(persona_filter={}).eval_concurrency == 2
    body = {"evaluator": "openai_decisions", "persona_filter": {}}
    assert JobCreate(**body).eval_concurrency == 48
    assert JobCreate(**body, eval_concurrency=3).eval_concurrency == 3
    with pytest.raises(ValidationError):
        JobCreate(**body, eval_concurrency=49)
    with pytest.raises(ValidationError):
        JobCreate(persona_filter={}, eval_concurrency=9)


@pytest.mark.parametrize("status", [200, 429, 500])
def test_decisions_batch_two_workers(fresh_conn, monkeypatch, tmp_path, status):
    from nemotron_ab.queue_worker import _process_one_task_with_fresh_conn

    monkeypatch.setattr(job_tasks_worker, "OUTPUT_BASE", tmp_path / "results")
    rows = [{"age": age, "uuid": f"p{age}"} for age in range(20, 28)]
    monkeypatch.setattr(validator_runner, "_retrieve_filtered_personas", lambda *a, **kw: rows)
    key = "isolated-key-for-test"
    calls = []
    active = peak = 0
    lock = threading.Lock()
    gate = threading.Barrier(4, timeout=4)

    def post(self, url, *, headers, **kwargs):
        nonlocal active, peak
        assert headers["Authorization"] == f"Bearer {key}"
        request = kwargs["json"]
        body = json.loads(request["input"])
        age, arm = body["페르소나"]["age"], body["문구"]
        with lock:
            active += 1
            peak = max(peak, active)
            calls.append((age, arm))
            n = len(calls)
        try:
            if 2 <= n <= 5:
                gate.wait()
            if status == 429 or (status == 500 and (age, arm) == (22, "B")):
                return httpx.Response(status, text=f"invalid {key}")
            time.sleep(0.005 if arm == "B" else 0.02)
            return httpx.Response(200, json={
                "answers": [
                    {"name": q["name"], "type": "predicate", "probability": (age + (50 if arm == "A" else 0)) / 100}
                    for q in request["questions"]
                ],
                "usage": {"input_tokens": age, "output_tokens": 0, "total_tokens": age},
            })
        finally:
            with lock:
                active -= 1

    monkeypatch.setattr(httpx.Client, "post", post)

    async def submit():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            created = await client.post("/jobs", headers={"X-OpenAI-API-Key": key}, json={
                "text_a": "A", "text_b": "B", "persona_filter": {}, "evaluator": "openai_decisions",
                "eval_concurrency": 4, "max_personas": 8,
            })
            return created.json()["id"]

    jid = asyncio.run(submit())
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(_process_one_task_with_fresh_conn, [db.default_sqlite_path()] * 2))
    assert results.count(None) == 1
    assert peak == (1 if status == 429 else 4) and len(calls) == len(set(calls))
    job = db.fetch_job(fresh_conn, jid)
    counts = db.job_task_status_counts(fresh_conn, jid)
    assert counts["pending"] == counts["running"] == 0
    assert fresh_conn.execute("SELECT COUNT(*) FROM job_credentials").fetchone()[0] == 0
    assert key not in "\n".join(fresh_conn.iterdump())
    if status == 429:
        assert len(calls) == 1 and counts["failed"] == 8
        assert db.job_token_totals(fresh_conn, jid)["http_unsent"] == 15
        assert job["status"] == "failed" and "HTTP 429" in job["error_message"]
    else:
        assert len(calls) == 16 and job["status"] == "completed"
        folder = tmp_path / f"results/job_{jid}/result"
        report = json.loads((folder / f"job_{jid}.report.json").read_text())
        assert (folder / f"job_{jid}.report.md").is_file()
        partial = [json.loads(x) for x in (folder / f"job_{jid}.partial.jsonl").read_text().splitlines()]
        assert counts["completed"] == len(partial) == (8 if status == 200 else 7)
        assert counts["failed"] == report["funnel"]["flow"]["failed_personas"] == (status == 500)
        assert report["tokens"]["total_tokens"] == sum(2 * item["age"] for item in partial) + (22 if status == 500 else 0)
        assert report["tokens"]["http_attempted"] == 16
        assert report["tokens"]["http_succeeded"] == (15 if status == 500 else 16)
        assert report["tokens"]["http_failed"] == int(status == 500)
        assert report["report"]["final_winner"] == ("inconclusive" if status == 500 else "A")
        assert report["runtime"]["total_sec"] >= report["runtime"]["evaluation_sec"] > 0
        for item in partial:
            assert item["scores"]["A"]["interest"] == item["age"] + 50
            assert item["scores"]["B"]["trust"] == item["age"]
        job_tasks_worker.try_finalize_job(fresh_conn, jid)
        kind = "warning" if status == 500 else "success"
        assert fresh_conn.execute("SELECT COUNT(*) FROM notifications WHERE type=?", (kind,)).fetchone()[0] == 1

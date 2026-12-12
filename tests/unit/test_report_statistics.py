"""Read-only drill-down for saved and historical reports."""

import json

import pytest
from fastapi import HTTPException

from backend.routers.jobs import get_report_statistics
from backend.services.report_statistics import report_statistics
from nemotron_ab import db
from nemotron_ab.scoring import METRIC_NAMES


@pytest.fixture
def archived(fresh_conn, tmp_path):
    jid = db.enqueue_job(fresh_conn, "review", {"max_personas": 8}, status="running")
    path = tmp_path / "report.json"
    partial = tmp_path / "scores.jsonl"
    rows = [
        {
            "persona_id": f"private-id-{i}",
            "campaign_id": "private-campaign",
            "age": 50 if i >= 6 else 22 + i,
            "bucket": "50s" if i >= 6 else "20s",
            "scores": {
                "A": {"interest": 80, "trust": 70, "purchase_intent": 20, "click_intent": 50},
                "B": {"interest": 40, "trust": 60, "purchase_intent": 70, "click_intent": 50},
            },
            "winner": "B",
            "reason": "점수 비교",
            "raw": {"persona": "private-persona"},
            "engine": {"input": "private-credentials"},
        }
        for i in range(8)
    ]
    document = {
        "campaign": {"id": "private-campaign", "text_a": "private-a", "text_b": "private-b"},
        "report": {
            "overall": {"count": 8, "avg_score": {"A": 80, "B": 40}},
            "metric_weights": {"interest": 100, "trust": 0, "purchase_intent": 0, "click_intent": 0},
        },
        "funnel": {"flow": {"scored_personas": 8, "selected_personas": 8, "failed_personas": 0}},
    }
    path.write_text(json.dumps(document))
    partial.write_text("".join(json.dumps(row) + "\n" for row in rows))
    db.complete_job(fresh_conn, jid, str(path), str(partial), {"final_winner": "A"})
    return jid, path, partial, rows


def test_historical_statistics_read_only_and_anonymous(archived, fresh_conn):
    jid, path, partial, _ = archived
    before = path.read_bytes(), partial.read_bytes(), list(fresh_conn.iterdump())
    result = get_report_statistics(jid)
    assert result == report_statistics(fresh_conn, jid)
    assert (path.read_bytes(), partial.read_bytes(), list(fresh_conn.iterdump())) == before
    assert result["available"] and result["source"] == "jsonl" and result["original_goal"] == "weighted"
    assert result["requested"] == result["selected"] == result["scored"] == len(result["rows"]) == 8
    assert result["partial"] is False and result["failed"] == 0
    assert result["metric_weights"]["interest"] == 1
    assert "private-" not in json.dumps(result)
    assert [r["index"] for r in result["rows"]] == list(range(1, 9))
    assert set(result["rows"][0]) == {"age", "index", "scores", "reason", "bucket"}
    reports = result["objectives"]
    assert set(reports) == set(METRIC_NAMES)
    assert reports["weighted"]["final_winner"] == "A"
    assert reports["purchase_intent"]["final_winner"] == "B"
    assert reports["purchase_intent"]["paired_interval"]["high"] == -50
    assert reports["click_intent"]["final_winner"] == "tie"
    assert reports["click_intent"]["overall"]["win_count"] == {"A": 0, "B": 0, "tie": 8}
    groups = reports["weighted"]["summary_by_bucket"]
    assert groups["50s"]["age_min"] == groups["50s"]["age_max"] == 50
    assert groups["40s"]["age_min"] is None


def test_committed_scores_have_priority(archived, fresh_conn):
    jid, _, partial, rows = archived
    for row in rows:
        task = db.insert_job_task(fresh_conn, jid, "llm_score", {})
        db.complete_task(fresh_conn, task, result=row)
    partial.unlink()
    assert get_report_statistics(jid)["source"] == "database"


@pytest.mark.parametrize(
    "problem",
    [
        "missing",
        "short",
        "duplicate",
        "corrupt",
        "score",
        "age",
        "bucket",
        "count",
        "avg",
        "metric",
        "campaign",
    ],
)
def test_untrustworthy_sample_returns_no_alternate_results(archived, problem):
    jid, path, partial, rows = archived
    if problem == "missing":
        partial.unlink()
    elif problem == "corrupt":
        with partial.open("a") as out:
            out.write("truncated")
    elif problem in ("count", "avg"):
        doc = json.loads(path.read_text())
        if problem == "count":
            doc["funnel"]["flow"]["selected_personas"] = 10
        else:
            doc["report"]["overall"]["avg_score"]["B"] = 41
        path.write_text(json.dumps(doc))
    else:
        if problem == "short":
            rows.pop()
        elif problem == "duplicate":
            rows[-1] = rows[0]
        elif problem == "score":
            rows[0]["scores"]["B"]["trust"] = float("nan")
        elif problem == "metric":
            del rows[0]["scores"]["A"]["interest"]
        elif problem == "age":
            rows[0]["age"] = 8
        elif problem == "bucket":
            rows[0]["bucket"] = "50s"
        elif problem == "campaign":
            rows[0]["campaign_id"] = "other"
        partial.write_text("".join(json.dumps(row) + "\n" for row in rows))
    result = get_report_statistics(jid)
    assert set(result) == {"available", "reason"}
    assert result["available"] is False and str(partial) not in result["reason"]


@pytest.mark.parametrize("reason", ["identical", "failed", "shortfall", "partial"])
def test_inconclusive_never_promotes_alternate_winner(archived, reason):
    jid, path, _, _ = archived
    doc = json.loads(path.read_text())
    if reason == "identical":
        doc["campaign"]["text_b"] = doc["campaign"]["text_a"]
    elif reason == "failed":
        doc["funnel"]["flow"].update(selected_personas=9, requested_personas=9, failed_personas=1)
    elif reason == "shortfall":
        doc["funnel"]["flow"]["requested_personas"] = 24
    else:
        doc["partial"] = True
    path.write_text(json.dumps(doc))
    result = get_report_statistics(jid)
    assert result["available"]
    assert result["partial"] == (reason != "identical")
    assert all(view["final_winner"] == "inconclusive" for view in result["objectives"].values())


def test_nonexistent_report_404(fresh_conn):
    with pytest.raises(HTTPException) as error:
        get_report_statistics(404)
    assert error.value.status_code == 404

"""Recovery of prior successful analysis and accounting without real provider calls."""

from __future__ import annotations

import json
from unittest.mock import Mock

import pytest

from nemotron_ab import db
from nemotron_ab import report_synthesis as syn


def _setup(conn, folder, final="A"):
    jid = db.enqueue_job(conn, "analysis", {}, status="running")
    report = folder / "report.json"
    partial = folder / "partial.jsonl"
    report.write_text(
        json.dumps(
            {
                "campaign": {"text_a": "A", "text_b": "B"},
                "report": {
                    "primary_metric": "trust",
                    "final_winner": final,
                    "paired_interval": {"low": -2, "high": 4},
                    "overall": {"count": 1},
                },
            }
        )
    )
    report.with_suffix(".md").write_text("# report\n")
    partial.write_text('{"persona_id":"p1","winner":"A"}\n')
    db.complete_job(conn, jid, str(report), str(partial), {"final_winner": final})
    return jid, report


def _success(name):
    return (
        {"headline": name, "executive_summary": "분석"},
        {"prompt_tokens": 4, "completion_tokens": 3, "total_tokens": 7},
        False,
    )


def test_regeneration_counts_successes_and_preserves_last_on_failure(fresh_conn, tmp_path, monkeypatch):
    jid, report = _setup(fresh_conn, tmp_path)
    results = [_success("first"), _success("next"), RuntimeError("secret-provider-key")]
    monkeypatch.setattr(syn, "run_synthesis_llm", Mock(side_effect=results))
    for _ in range(2):
        syn.synthesize_job_report(fresh_conn, jid)
    previous = json.loads(report.read_text())
    old_md = report.with_suffix(".md").read_text()
    assert previous["tokens"]["synthesis_call_count"] == 2
    assert previous["tokens"]["synthesis_total_tokens"] == previous["tokens"]["total_tokens"] == 14
    assert previous["synthesis"]["tokens"]["total_tokens"] == 7
    with pytest.raises(ValueError) as error:
        syn.synthesize_job_report(fresh_conn, jid)
    assert "secret-provider-key" not in str(error.value) + report.read_text()
    saved = json.loads(report.read_text())
    assert saved["synthesis"] == previous["synthesis"]
    assert saved["synthesis_history"][-1]["status"] == "failed"
    assert saved["tokens"] == previous["tokens"]
    assert old_md == report.with_suffix(".md").read_text()
    summary = json.loads(db.fetch_job_result(fresh_conn, jid)["summary_json"])
    assert summary["synthesis_headline"] == "next"
    assert summary["tokens"] == saved["tokens"]


def test_timeout_does_not_trigger_second_provider_call(fresh_conn, tmp_path, monkeypatch):
    jid, report = _setup(fresh_conn, tmp_path)
    model = Mock()
    model.invoke.side_effect = TimeoutError("do-not-expose")
    factory = Mock(return_value=model)
    monkeypatch.setattr(syn, "make_chat_llm", factory)
    with pytest.raises(ValueError):
        syn.synthesize_job_report(fresh_conn, jid)
    assert model.invoke.call_count == 1
    assert factory.call_args.kwargs["max_retries"] == 0
    assert "do-not-expose" not in report.read_text()


@pytest.mark.parametrize(
    "final,label", [("tie", "무승부"), ("inconclusive", "추천 보류"), (None, "추천 보류")]
)
def test_synthesis_uses_objective_without_fabricating_winner(fresh_conn, tmp_path, monkeypatch, final, label):
    jid, report = _setup(fresh_conn, tmp_path, final)
    monkeypatch.setattr(syn, "run_synthesis_llm", Mock(return_value=_success("A 추천")))
    syn.synthesize_job_report(fresh_conn, jid)
    saved = json.loads(report.read_text())
    content = saved["synthesis"]["content"]
    assert content["headline"].startswith(label)
    assert "A 추천" not in content["full_markdown"]
    snapshot = saved["synthesis"]["inputs_used"]["aggregation"]
    assert snapshot["primary_metric"] == "trust"
    assert snapshot["paired_interval"]["low"] == -2


def test_db_failure_restores_original_export(fresh_conn, tmp_path, monkeypatch):
    jid, report = _setup(fresh_conn, tmp_path)
    monkeypatch.setattr(syn, "run_synthesis_llm", Mock(return_value=_success("new")))
    monkeypatch.setattr(db, "patch_job_result_summary", Mock(side_effect=RuntimeError("test failure")))
    old = report.read_text()
    with pytest.raises(RuntimeError):
        syn.synthesize_job_report(fresh_conn, jid)
    assert report.read_text() == old
    assert report.with_suffix(".md").read_text() == "# report\n"

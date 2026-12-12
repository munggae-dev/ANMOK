"""Checks shared by the CLI and task worker. No provider or vector DB needed."""

from __future__ import annotations

import json
import sys

import pytest

from nemotron_ab import laya_eval
from nemotron_ab.scoring import (
    DEFAULT_METRIC_WEIGHTS,
    aggregate_results,
    apply_scoring,
    metric_weights_for_payload,
)
from scripts import ab_validator as mv

WEIGHTS = DEFAULT_METRIC_WEIGHTS


def _row(a, b, index=0):
    return {
        "persona_id": f"p{index}",
        "bucket": "30s",
        "winner": "A",
        "reason": "테스트",
        "scores": {arm: dict.fromkeys(WEIGHTS, val) for arm, val in (("A", a), ("B", b))},
    }


def test_normalizes_weights_without_dropping_zeroes():
    assert metric_weights_for_payload({}) == WEIGHTS
    values = dict.fromkeys(WEIGHTS, 0)
    values["purchase_intent"] = 25
    weights = metric_weights_for_payload({"metric_weights": values})
    assert weights["purchase_intent"] == 1
    assert weights.keys() == WEIGHTS.keys()
    row = _row(80, 10)
    row["scores"]["B"]["purchase_intent"] = 98
    assert apply_scoring(row, weights)["winner"] == "B"


@pytest.mark.parametrize(
    "invalid",
    [{}, {"foo": 1}, dict.fromkeys(WEIGHTS, 0)]
    + [dict(WEIGHTS, interest=bad) for bad in (-1, float("inf"), float("nan"), "7", False)],
)
def test_invalid_weights_rejected(invalid):
    with pytest.raises(ValueError):
        metric_weights_for_payload({"metric_weights": invalid})


def test_all_ties_stay_ties_for_counts_and_recommendations():
    rows = [_row(50, 50, i) for i in range(24)]
    report = aggregate_results(rows, WEIGHTS)
    assert report["overall"]["win_rate"] == {"A": 0, "B": 0, "tie": 1}
    assert report["summary_by_bucket"]["30s"]["win_count"] == {"A": 0, "B": 0, "tie": 24}
    assert report["final_winner"] == "tie"
    assert not report["conditional_recommendation"]
    assert "무승부" in report["decision_reason"]
    assert report["paired_interval"]["low"] == report["paired_interval"]["high"] == 0
    assert all("안 A 우세" not in line for line in report["key_reasons"])


def test_aggregate_tie_does_not_break_in_favor_of_more_votes():
    rows = [_row(61, 60), _row(61, 60), _row(58, 60)]
    report = aggregate_results(rows, WEIGHTS)
    assert report["overall"]["win_count"]["A"] == 2
    assert report["final_winner"] == "tie"


@pytest.mark.parametrize("kwargs", [{"failed_count": 23}, {"expected_count": 24}, {"identical": True}])
def test_incomplete_or_identical_does_not_recommend(kwargs):
    report = aggregate_results([_row(40, 80)], WEIGHTS, **kwargs)
    assert report["final_winner"] == "inconclusive"
    assert "보류" in report["decision_reason"]
    assert not report["conditional_recommendation"]
    assert report["paired_interval"] is None
    assert "추천합니다" not in report["key_reasons"][0]


def test_objective_changes_primary_summary_while_preserving_weighted_metrics():
    row = _row(80, 10)
    row["scores"]["B"]["purchase_intent"] = 98
    assert apply_scoring(row, WEIGHTS)["winner"] == "A"
    scored = apply_scoring(row, WEIGHTS, "purchase_intent")
    assert scored["winner"] == "B"
    assert scored["confidence"] == pytest.approx(0.18)
    assert scored["weighted_score"]["A"] > scored["weighted_score"]["B"]
    report = aggregate_results([row], WEIGHTS, primary_metric="purchase_intent")
    assert report["final_winner"] == "B"
    assert report["metric_means"]["purchase_intent"] == {"A": 80, "B": 98}
    assert report["overall"]["avg_score"] == {"A": 80, "B": 98}
    assert report["overall"]["avg_weighted_score"] == pytest.approx(scored["weighted_score"])
    assert report["summary_by_bucket"]["30s"]["win_rate"]["B"] == 1
    assert "가중 점수는 A" in report["decision_reason"]


def test_bootstrap_stays_paired_stable_and_symmetric_on_arm_swap():
    rows = [_row(a, b, i) for i, (a, b) in enumerate([(91, 80), (3, 18), (25, 27), (31, 58)])]
    interval = aggregate_results(rows, WEIGHTS)["paired_interval"]
    assert interval == aggregate_results(list(reversed(rows)), WEIGHTS)["paired_interval"]
    swapped = [dict(r, scores={"A": r["scores"]["B"], "B": r["scores"]["A"]}) for r in rows]
    other = aggregate_results(swapped, WEIGHTS)["paired_interval"]
    assert other["difference"] == -interval["difference"]
    assert (other["low"], other["high"]) == (-interval["high"], -interval["low"])
    constants = [_row(a, a + 5, a) for a in range(4, 90, 5)]
    definite = aggregate_results(constants, WEIGHTS)["paired_interval"]
    assert definite["low"] == definite["high"] == -5


def test_laya_preserves_exact_tie(monkeypatch):
    class Fake:
        def predict(self, state, questions, **kwargs):
            return {
                "answers": {q: {"probabilities": {"A": 0.4, "B": 0.6}} for q in questions},
                "usage": {},
            }

    monkeypatch.setattr(laya_eval, "_get_agent", Fake)
    p = mv.Persona("1", 35, "30s", {"age": 35})
    result, _ = laya_eval.evaluate_persona_laya(p, {"text_a": "안녕", "text_b": "안녕"}, WEIGHTS)
    assert result["winner"] == "tie"
    assert result["confidence"] == 0


def test_legacy_cli_preserves_selected_ids_and_primary_metric(tmp_path, monkeypatch):
    cohort = tmp_path / "cohort.jsonl"
    cohort.write_text("".join(json.dumps({"age": 30, "uuid": f"p{n}"}) + "\n" for n in range(8)))
    campaign = tmp_path / "campaign.json"
    campaign.write_text(json.dumps([{"id": "test", "text_a": "A", "text_b": "B", "context": ""}]))
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "ab_validator",
            "--max-personas",
            "8",
            "--persona-file",
            str(cohort),
            "--campaign-file",
            str(campaign),
            "--output-dir",
            str(tmp_path),
            "--primary-metric",
            "trust",
            "--metric-weights",
            json.dumps(dict.fromkeys(WEIGHTS, 1)),
        ],
    )
    mv.main()
    report = json.loads((tmp_path / "test.report.json").read_text())["report"]
    assert report["primary_metric"] == "trust"
    assert report["metric_weights"] == dict.fromkeys(WEIGHTS, 0.25)
    assert report["metric_means"]["trust"] == report["overall"]["avg_score"]
    assert "주 지표 · 신뢰" in (tmp_path / "test.report.md").read_text()
    rows = [json.loads(line) for line in (tmp_path / "test.partial.jsonl").read_text().splitlines()]
    assert [row["persona_id"] for row in rows] == [f"p{n}" for n in range(8)]
    assert all(row["primary_score"]["A"] == row["scores"]["A"]["trust"] for row in rows)


def test_bucket_reasons_show_actual_sample_age_range():
    rows = [dict(_row(20, 10, i), age=50, bucket="50s") for i in range(5)]
    report = aggregate_results(rows, WEIGHTS)
    assert "만 50세 5명" in report["key_reasons"][1]
    assert report["summary_by_bucket"]["50s"]["age_max"] == 50


def test_mock_repeated_and_swapped_stimuli():
    p = mv.Persona("p1", 31, "30s", {"age": 31})
    first = mv.evaluate_with_mock(p, {"id": "j1", "text_a": "alpha", "text_b": "beta"}, WEIGHTS, seed=42)
    swap = mv.evaluate_with_mock(p, {"id": "j2", "text_a": "beta", "text_b": "alpha"}, WEIGHTS, seed=42)
    same = mv.evaluate_with_mock(p, {"id": "j3", "text_a": "alpha", "text_b": "alpha"}, WEIGHTS, seed=42)
    assert first["scores"]["A"] == swap["scores"]["B"] == same["scores"]["A"]
    assert first["scores"]["B"] == swap["scores"]["A"]
    assert same["winner"] == "tie"

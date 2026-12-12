"""Shared scoring and paired summaries for both the job worker and the CLI."""

from __future__ import annotations

import math
import random
from statistics import quantiles

from nemotron_ab.key_reasons import AGE_BUCKETS, build_key_reasons

DEFAULT_METRIC_WEIGHTS = {
    "interest": 0.25,
    "click_intent": 0.25,
    "purchase_intent": 0.35,
    "trust": 0.15,
}
METRIC_NAMES = {
    "weighted": "가중 점수",
    "interest": "관심도",
    "click_intent": "클릭 의향",
    "purchase_intent": "유료 구매 의향",
    "trust": "신뢰",
}


def metric_weights_for_payload(payload: dict) -> dict[str, float]:
    """Normalize percentages and fractions alike. Always retain all four score keys."""
    values = payload.get("metric_weights")
    if values is None:
        return DEFAULT_METRIC_WEIGHTS.copy()
    if not isinstance(values, dict) or values.keys() != DEFAULT_METRIC_WEIGHTS.keys():
        raise ValueError("네 가지 평가 지표의 가중치를 모두 지정하세요.")
    if any(
        isinstance(v, bool) or not isinstance(v, (float, int)) or not math.isfinite(v) or v < 0
        for v in values.values()
    ):
        raise ValueError("가중치는 0 이상의 유한한 숫자여야 합니다.")
    total = sum(values.values())
    if total <= 0 or not math.isfinite(total):
        raise ValueError("가중치 합계는 0보다 큰 유한한 숫자여야 합니다.")
    return {metric: values[metric] / total for metric in DEFAULT_METRIC_WEIGHTS}


def weighted_sum(score_map: dict[str, int], metric_weights: dict[str, float]) -> float:
    return math.fsum(score_map[k] * weight for k, weight in metric_weights.items())


def confidence_from_margin(score_a: float, score_b: float) -> float:
    """Legacy field, an absolute score gap normalized to the 100 point scale."""
    return min(1.0, abs(score_a - score_b) / 100.0)


def _winner(a: float, b: float) -> str:
    # Decimal weights can introduce binary rounding noise even for mathematical ties.
    if math.isclose(a, b, rel_tol=0, abs_tol=1e-10):
        return "tie"
    return "A" if a > b else "B"


def apply_scoring(result: dict, metric_weights: dict[str, float], primary_metric: str = "weighted") -> dict:
    """Score both variants using the declared objective, never the provider's tie breaker."""
    if primary_metric not in METRIC_NAMES:
        raise ValueError("지원하지 않는 주 지표입니다.")
    scores = result["scores"]
    weighted = {arm: weighted_sum(scores[arm], metric_weights) for arm in ("A", "B")}
    primary = (
        weighted if primary_metric == "weighted" else {arm: scores[arm][primary_metric] for arm in ("A", "B")}
    )
    winner = _winner(primary["A"], primary["B"])
    return {
        **result,
        "weighted_score": weighted,
        "primary_score": primary,
        "winner": winner,
        "confidence": 0.0 if winner == "tie" else confidence_from_margin(primary["A"], primary["B"]),
    }


def _means(rows: list[dict], field: str, metric: str | None = None) -> dict[str, float]:
    return {
        arm: round(
            math.fsum(r[field][arm][metric] if metric else r[field][arm] for r in rows) / max(1, len(rows)), 4
        )
        for arm in ("A", "B")
    }


def _summary(rows: list[dict]) -> dict:
    n = len(rows)
    ages = [int(r["age"]) for r in rows if r.get("age") is not None]
    wins = {k: sum(r["winner"] == k for r in rows) for k in ("A", "B", "tie")}
    return {
        "count": n,
        "age_min": min(ages, default=None),
        "age_max": max(ages, default=None),
        "win_count": wins,
        "win_rate": {k: round(value / max(1, n), 4) for k, value in wins.items()},
        "avg_score": _means(rows, "primary_score"),
        "avg_weighted_score": _means(rows, "weighted_score"),
        "avg_confidence": round(math.fsum(r["confidence"] for r in rows) / max(1, n), 4),
    }


def _paired_interval(rows: list[dict]) -> dict | None:
    """Percentile bootstrap of paired A−B differences, conditional on these synthetic personas."""
    n = len(rows)
    if n < 2:
        return None
    # Persona identity, not task completion order, determines the resampling order.
    stable = sorted(rows, key=lambda r: str(r.get("persona_id", "")))
    gaps = [r["primary_score"]["A"] - r["primary_score"]["B"] for r in stable]
    rng = random.Random(42)
    means = [math.fsum(rng.choices(gaps, k=n)) / n for _ in range(2000)]
    cutoffs = quantiles(means, n=40, method="inclusive")
    return {
        "n": n,
        "method": "paired_bootstrap",
        "level": 0.95,
        "difference": round(math.fsum(gaps) / n, 4),
        "low": round(cutoffs[0], 4),
        "high": round(cutoffs[-1], 4),
    }


def aggregate_results(
    results: list[dict],
    metric_weights: dict[str, float],
    *,
    primary_metric: str = "weighted",
    failed_count: int = 0,
    expected_count: int | None = None,
    identical: bool = False,
) -> dict:
    """Apply the same objective to individual votes, bucket means and the complete sample."""
    weights = metric_weights_for_payload({"metric_weights": metric_weights})
    rows = [apply_scoring(row, weights, primary_metric) for row in results]
    buckets = {b: _summary([row for row in rows if row["bucket"] == b]) for b in AGE_BUCKETS}
    overall = _summary(rows)
    means = {metric: _means(rows, "scores", metric) for metric in weights}
    interval = _paired_interval(rows)
    label = METRIC_NAMES[primary_metric]
    n = len(rows)
    hold = []
    if identical:
        hold.append("두 안의 입력이 동일합니다.")
    if failed_count:
        hold.append(f"{failed_count}명의 평가가 실패했습니다.")
    if not n:
        hold.append("평가가 완료된 표본이 없습니다.")
    elif expected_count is not None and n < expected_count:
        hold.append(f"목표 {expected_count}명 중 {n}명의 결과만 확보했습니다.")

    if hold:
        final = "inconclusive"
        reason = " ".join([*hold, "최종 추천을 보류합니다."])
    else:
        final = _winner(overall["avg_score"]["A"], overall["avg_score"]["B"])
        if final == "tie":
            reason = f"두 안의 평균 {label} 기준으로 무승부입니다."
        else:
            reason = f"{label} 기준으로 이 표본에서 {final}안이 앞섰습니다."
            if interval and interval["low"] <= 0 <= interval["high"]:
                reason += " 표본을 다시 뽑은 점수 차이 구간에 0이 포함돼 우세가 불확실합니다."
            weighted = overall["avg_weighted_score"]
            weighted_leader = _winner(weighted["A"], weighted["B"])
            if primary_metric != "weighted" and weighted_leader not in (final, "tie"):
                reason += f" 가중 점수는 {weighted_leader}안이 더 높습니다."

    conditional = []
    if final in ("A", "B"):
        for bucket, summary in buckets.items():
            scores = summary["avg_score"]
            local = _winner(scores["A"], scores["B"])
            if local != final and abs(scores["A"] - scores["B"]) >= 3.0:
                conditional.append({"bucket": bucket, "winner": local, "reason": f"{label} 차이 3점 이상"})

    return {
        "metric_weights": weights,
        "primary_metric": primary_metric,
        "metric_means": means,
        "summary_by_bucket": buckets,
        "overall": overall,
        "final_winner": final,
        "decision_reason": reason,
        "paired_interval": interval,
        "conditional_recommendation": conditional,
        "key_reasons": build_key_reasons(
            all_rows=rows,
            overall=overall,
            summary_by_bucket=buckets,
            final_winner=final,
            primary_label=label,
            decision_reason=reason,
            max_items=10,
        ),
    }

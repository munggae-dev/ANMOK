"""Independent Decisions predicates with bounded, job-scoped HTTP concurrency."""

import json
import math
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

import httpx

from nemotron_ab.laya_eval import METRICS
from nemotron_ab.prompt_profile import truncate_persona_view
from nemotron_ab.scoring import apply_scoring, weighted_sum

MODEL = "gpt-6-luna"
ENDPOINT = "https://api.openai.com/v1/decisions"
MAX_CONCURRENCY = 48
_POOL = ThreadPoolExecutor(max_workers=MAX_CONCURRENCY, thread_name_prefix="decisions")


class DecisionsError(ValueError):
    """Only sanitized messages may be persisted in the queue."""

    def __init__(self, message: str, *, stop: bool = False, unknown: bool = False):
        super().__init__(message)
        self.stop = stop
        self.unknown = unknown


def _request(client, key, state, questions):
    try:
        response = client.post(
            ENDPOINT,
            headers={"Authorization": f"Bearer {key}"},
            json={"model": MODEL, "input": json.dumps(state, ensure_ascii=False), "questions": questions},
        )
    except httpx.RequestError:
        raise DecisionsError("OpenAI Decisions 연결 실패", unknown=True) from None
    if not response.is_success:
        # Provider error bodies can echo an invalid API key.
        raise DecisionsError(
            f"OpenAI Decisions 요청 실패 (HTTP {response.status_code})",
            stop=response.status_code in (400, 401, 403, 404, 429),
        )
    try:
        data = response.json()
        values = {}
        for answer in data["answers"]:
            name = answer["name"]
            probability = answer["probability"]
            if (
                answer["type"] != "predicate"
                or name in values
                or isinstance(probability, bool)
                or not math.isfinite(probability)
                or not 0 <= probability <= 1
            ):
                raise ValueError
            values[name] = round(100 * probability)
        if values.keys() != {q["name"] for q in questions}:
            raise ValueError
        usage = {
            "prompt_tokens": int(data["usage"]["input_tokens"]),
            "completion_tokens": int(data["usage"]["output_tokens"]),
            "total_tokens": int(data["usage"]["total_tokens"]),
        }
        if min(usage.values()) < 0:
            raise ValueError
        return values, usage
    except (KeyError, TypeError, ValueError, OverflowError):
        raise DecisionsError("OpenAI Decisions 응답에서 유효한 평가 점수를 읽지 못했습니다.") from None


def _combine(arms, metrics, max_reason_chars):
    scores = {arm: arms[arm][0] for arm in ("A", "B")}
    usage = {key: arms["A"][1][key] + arms["B"][1][key] for key in arms["A"][1]}
    weighted = {arm: weighted_sum(values, metrics) for arm, values in scores.items()}
    return apply_scoring({
        "scores": scores,
        "reason": f"OpenAI Decisions 가중 점수: A {weighted['A']:.1f}, B {weighted['B']:.1f}"[:max_reason_chars],
        "engine": {"name": "openai_decisions", "model": MODEL, "method": "predicate", "predict_calls": 2},
    }, metrics), usage


def evaluate_decisions_batch(personas, campaign, metrics, max_reason_chars, max_persona_chars, api_key, concurrency, *, record=None):
    """Yield one result or sanitized error per task. Never retry a billable request."""
    questions = [
        {"name": name, "type": "predicate", "instructions": f"주어진 페르소나가 맥락 속 문구에 {METRICS[name][0]}"}
        for name in metrics
    ]

    def requests():
        for tid, persona in personas.items():
            view = truncate_persona_view(dict(sorted(persona.raw.items())), max_chars=max_persona_chars)
            for arm in ("A", "B"):
                yield tid, arm, {
                    "문구": campaign[f"text_{arm.lower()}"],
                    "맥락": campaign.get("context", ""),
                    "페르소나": view,
                }

    limit = min(MAX_CONCURRENCY, max(1, int(concurrency)))
    # The first real arm doubles as the credential check. No extra billable probe.
    window = 1
    remaining = requests()
    inflight = {}
    partial = {}
    failures = {}
    stop_reason = None
    validated = False
    consecutive_errors = 0
    with httpx.Client(timeout=45, trust_env=False, follow_redirects=False) as client:
        while True:
            while not stop_reason and len(inflight) < window:
                item = next(remaining, None)
                if item is None:
                    break
                tid, arm, state = item
                if tid not in failures:
                    if record:
                        record(tid, arm, "sending")
                    inflight[_POOL.submit(_request, client, api_key, state, questions)] = (tid, arm)
            if not inflight:
                break
            done, _ = wait(inflight, return_when=FIRST_COMPLETED)
            for future in done:
                tid, arm = inflight.pop(future)
                try:
                    answer = future.result()
                except DecisionsError as exc:
                    if record:
                        record(tid, arm, "unknown" if exc.unknown else "failed")
                    failures[tid] = str(exc)
                    window = max(1, window // 2)
                    consecutive_errors += 1
                    if not validated or exc.stop or consecutive_errors >= 3:
                        stop_reason = str(exc)
                    continue
                if record:
                    record(tid, arm, "ok", answer[1])
                validated = True
                consecutive_errors = 0
                window = min(limit, max(4, window * 2))
                arms = partial.setdefault(tid, {})
                arms[arm] = answer
                if len(arms) == 2:
                    yield tid, _combine(arms, metrics, max_reason_chars), None
    for tid in personas:
        if len(partial.get(tid, {})) != 2:
            yield tid, None, failures.get(tid) or stop_reason or "OpenAI Decisions 평가 실패"

import json
import logging
import os
import subprocess
import threading
from pathlib import Path
from typing import Any

import chromadb
from sentence_transformers import SentenceTransformer

from nemotron_ab.config import get_embed_model_name
from nemotron_ab.persona_filter_schema import retrieval_fanout_multiplier
from nemotron_ab.persona_where import chroma_where_and, district_prefix_keyword
from nemotron_ab.torch_device import resolve_torch_device

ROOT_DIR = Path(__file__).resolve().parents[2]

# 서브프로세스: unset 또는 0 이하 → 타임아웃 없음(기존과 동일). 예: 3600
_ENV_SUBPROCESS_TIMEOUT = "AB_VALIDATOR_SUBPROCESS_TIMEOUT_SEC"
# 1/true/yes → stdout/stderr를 캡처하지 않고 상속(디버깅용)
_ENV_SUBPROCESS_STREAM = "MARKETING_VALIDATOR_SUBPROCESS_STREAM"
_MAX_ERR_CHARS = 6000


def _truncate_for_error(text: str, limit: int = _MAX_ERR_CHARS) -> str:
    text = text.strip()
    if not text:
        return ""
    if len(text) <= limit:
        return text
    return text[:limit] + "\n... [출력 잘림] ..."


def _subprocess_timeout_sec() -> float | None:
    raw = os.environ.get(_ENV_SUBPROCESS_TIMEOUT, "").strip()
    if not raw:
        return None
    try:
        sec = float(raw)
    except ValueError:
        return None
    return sec if sec > 0 else None


def _subprocess_stream_output() -> bool:
    return os.environ.get(_ENV_SUBPROCESS_STREAM, "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )


def _cmd_summary(cmd: list[str]) -> str:
    if not cmd:
        return "(빈 명령)"
    if len(cmd) <= 2:
        return " ".join(cmd)
    return f"{cmd[0]} {cmd[1]} ... ({len(cmd)} 인자)"


def _format_subprocess_failure(completed: subprocess.CompletedProcess, cmd: list[str]) -> str:
    parts = [
        f"validator 종료 코드 {completed.returncode}",
        f"명령: {_cmd_summary(cmd)}",
    ]
    err = _truncate_for_error(completed.stderr or "")
    out = _truncate_for_error(completed.stdout or "")
    if err:
        parts.append(f"stderr:\n{err}")
    if out:
        parts.append(f"stdout:\n{out}")
    if not err and not out:
        parts.append("(캡처된 stdout/stderr 없음)")
    return "\n\n".join(parts)


def _format_timeout_error(cmd: list[str], timeout_sec: float | None, exc: subprocess.TimeoutExpired) -> str:
    ts_display = str(timeout_sec) if timeout_sec is not None else "?"
    parts = [
        f"validator 서브프로세스 타임아웃 ({ts_display}초, {_ENV_SUBPROCESS_TIMEOUT})",
        f"명령: {_cmd_summary(cmd)}",
    ]

    def _maybe_text(chunk: object) -> str:
        if chunk is None:
            return ""
        if isinstance(chunk, bytes):
            return chunk.decode(errors="replace")
        return str(chunk)

    out = _maybe_text(exc.output)
    err = _maybe_text(exc.stderr)
    if out:
        parts.append(f"stdout(일부):\n{_truncate_for_error(out)}")
    if err:
        parts.append(f"stderr(일부):\n{_truncate_for_error(err)}")
    return "\n\n".join(parts)


def _run_ab_validator_subprocess(cmd: list[str]) -> subprocess.CompletedProcess:
    timeout = _subprocess_timeout_sec()
    stream = _subprocess_stream_output()
    base_kw: dict[str, Any] = {
        "check": False,
        "cwd": str(ROOT_DIR),
    }
    if timeout is not None:
        base_kw["timeout"] = timeout
    if stream:
        base_kw["stdout"] = None
        base_kw["stderr"] = None
        try:
            return subprocess.run(cmd, **base_kw)
        except subprocess.TimeoutExpired as e:
            raise RuntimeError(_format_timeout_error(cmd, timeout, e)) from e
    base_kw["capture_output"] = True
    base_kw["text"] = True
    try:
        return subprocess.run(cmd, **base_kw)
    except subprocess.TimeoutExpired as e:
        raise RuntimeError(_format_timeout_error(cmd, timeout, e)) from e


SCRIPT_PATH = ROOT_DIR / "scripts" / "ab_validator.py"
OUTPUT_BASE = ROOT_DIR / "outputs" / "jobs"
_RETRIEVAL_MODEL = None
_MODEL_LOCK = threading.Lock()


def _embed_query(text: str) -> list[float]:
    global _RETRIEVAL_MODEL
    with _MODEL_LOCK:
        if _RETRIEVAL_MODEL is None:
            device = resolve_torch_device(os.environ.get("RETRIEVAL_DEVICE", "auto"))
            _RETRIEVAL_MODEL = SentenceTransformer(get_embed_model_name(), device=device)
        return _RETRIEVAL_MODEL.encode(
            [text], convert_to_numpy=True, normalize_embeddings=True, show_progress_bar=False,
        )[0].tolist()


def warm_local_retrieval() -> None:
    """Warm only explicitly local models and existing indexes, without creating jobs."""
    path = ROOT_DIR / "persona_db"
    if (
        os.getenv("PERSONA_PREWARM", "auto").lower() in ("0", "false", "off")
        or os.getenv("PERSONA_RETRIEVE_BACKEND", "").strip().lower() == "langchain_chroma"
        or not (path / "chroma.sqlite3").is_file()
        or not Path(get_embed_model_name()).is_dir()
    ):
        return
    try:
        vector = _embed_query("페르소나 검색")
        client = chromadb.PersistentClient(path=str(path.resolve()))
        collection = client.get_collection(name="marketing_personas")
        collection.query(query_embeddings=[vector], n_results=1, include=[])
        logging.getLogger("uvicorn.error").info("Local persona retrieval ready")
    except Exception:
        logging.getLogger("uvicorn.error").warning("Persona warmup failed. Retrying on first job.", exc_info=True)


def _resolve_python_executable() -> str:
    """레거시 서브프로세스용 파이썬 실행 경로.

    우선순위: 1) NEMOTRON_AB_PY 환경변수, 2) ./venv/bin/python, 3) 현재 sys.executable.
    OSS 배포 시 사용자의 venv 위치가 다를 수 있어 환경변수 오버라이드를 제공합니다.
    """
    import sys as _sys

    env = os.environ.get("NEMOTRON_AB_PY", "").strip()
    if env:
        return env
    candidate = ROOT_DIR / "venv" / "bin" / "python"
    if candidate.exists():
        return str(candidate)
    return _sys.executable


def _make_campaign_payload(job_id: int, payload: dict) -> list[dict]:
    camp = {
        "id": f"job_{job_id}",
        "context": str(payload.get("context", "") or ""),
        "text_a": payload.get("text_a", ""),
        "text_b": payload.get("text_b", ""),
    }
    if payload.get("image_a"):
        camp["image_a"] = payload["image_a"]
    if payload.get("image_b"):
        camp["image_b"] = payload["image_b"]
    return [camp]


def _retrieve_filtered_personas(payload: dict, max_personas: int) -> list[dict]:
    import os

    from nemotron_ab.persona_retrieval import (
        build_retrieval_query_text,
        clamp_retrieval_k_per_bucket,
        prepare_proportions,
        retrieve_personas_balanced_chroma,
        retrieve_personas_balanced_langchain,
        use_legacy_single_query_retrieval,
    )

    rk = clamp_retrieval_k_per_bucket(payload.get("retrieval_k_per_bucket"))
    prepare_proportions(payload, ROOT_DIR / "persona_db" / "chroma.sqlite3")
    legacy = use_legacy_single_query_retrieval() and payload.get("sampling_mode") != "proportional"

    if os.environ.get("PERSONA_RETRIEVE_BACKEND", "").strip().lower() == "langchain_chroma":
        from nemotron_ab.chroma_langchain import retrieve_personas_langchain

        if legacy:
            return retrieve_personas_langchain(payload, max_personas=max_personas, k=rk)
        return retrieve_personas_balanced_langchain(
            payload, max_personas=max_personas, per_bucket_k=rk
        )

    db_path = str((ROOT_DIR / "persona_db").resolve())
    collection_name = "marketing_personas"
    client = chromadb.PersistentClient(path=db_path)
    collection = client.get_collection(name=collection_name)
    query_embedding = _embed_query(build_retrieval_query_text(payload))

    if not legacy:
        return retrieve_personas_balanced_chroma(
            collection,
            query_embedding,
            payload,
            max_personas=max_personas,
            per_bucket_k=rk,
        )

    persona_filter = payload["persona_filter"]
    where = chroma_where_and(persona_filter)
    occ_needle = str(persona_filter.get("occupation_contains", "") or "").strip()
    district_kw = district_prefix_keyword(persona_filter)

    base_n = max(rk, max_personas, 20)
    mult = retrieval_fanout_multiplier(persona_filter)
    n_results = min(2000, max(base_n * mult, base_n))
    result = collection.query(
        query_embeddings=[query_embedding],
        where=where,
        n_results=n_results,
        include=["metadatas", "documents"],
    )
    ids = result.get("ids", [[]])[0]
    docs = result.get("documents", [[]])[0]
    metas = result.get("metadatas", [[]])[0]

    rows: list[dict] = []
    for idx, meta in enumerate(metas):
        if len(rows) >= max_personas:
            break
        row = dict(meta or {})
        row["uuid"] = ids[idx] if idx < len(ids) else f"p-{idx}"
        row["persona"] = docs[idx] if idx < len(docs) else ""
        row.setdefault("age", 0)
        row.setdefault("sex", "미상")
        row.setdefault("occupation", "미상")
        row.setdefault("province", "미상")
        row.setdefault("district", "미상")
        if occ_needle and occ_needle not in str(row.get("occupation", "")):
            continue
        if district_kw and district_kw not in str(row.get("district", "")):
            continue
        rows.append(row)

    if not rows and district_kw:
        offset = 0
        page = 1000
        while len(rows) < max_personas:
            got = collection.get(where=where, limit=page, offset=offset, include=["metadatas", "documents"])
            g_ids = got.get("ids") or []
            g_docs = got.get("documents") or []
            g_metas = got.get("metadatas") or []
            if not g_metas:
                break
            for idx, meta in enumerate(g_metas):
                if len(rows) >= max_personas:
                    break
                row = dict(meta or {})
                row["uuid"] = g_ids[idx] if idx < len(g_ids) else f"fallback-{offset+idx}"
                row["persona"] = g_docs[idx] if idx < len(g_docs) else ""
                row.setdefault("age", 0)
                row.setdefault("sex", "미상")
                row.setdefault("occupation", "미상")
                row.setdefault("province", "미상")
                row.setdefault("district", "미상")
                if occ_needle and occ_needle not in str(row.get("occupation", "")):
                    continue
                if district_kw and district_kw not in str(row.get("district", "")):
                    continue
                rows.append(row)
            if len(g_metas) < page:
                break
            offset += len(g_metas)
    return rows


def run_validator(job_id: int, payload: dict) -> tuple[Path, Path, dict]:
    job_dir = OUTPUT_BASE / f"job_{job_id}"
    job_dir.mkdir(parents=True, exist_ok=True)

    campaign_file = job_dir / "campaign.json"
    campaign_file.write_text(
        json.dumps(_make_campaign_payload(job_id, payload), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    max_personas = int(payload.get("max_personas") or 40)
    persona_rows = _retrieve_filtered_personas(payload, max_personas=max_personas)
    if not persona_rows:
        raise ValueError("필터 조건에 맞는 페르소나를 찾지 못했습니다.")
    persona_file = job_dir / "personas.jsonl"
    with persona_file.open("w", encoding="utf-8") as f:
        for row in persona_rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    output_dir = job_dir / "result"
    output_dir.mkdir(parents=True, exist_ok=True)

    evaluator = str(payload.get("evaluator") or "mock")
    cmd = [
        _resolve_python_executable(),
        str(SCRIPT_PATH),
        "--persona-source",
        "file",
        "--persona-file",
        str(persona_file),
        "--campaign-file",
        str(campaign_file),
        "--profile",
        payload.get("profile") or "small",
        "--output-dir",
        str(output_dir),
        "--evaluator",
        evaluator,
        "--eval-concurrency",
        str(payload.get("eval_concurrency") or 2),
        "--max-personas",
        str(max_personas),
    ]
    if payload.get("primary_metric"):
        cmd.extend(["--primary-metric", payload["primary_metric"]])
    if payload.get("metric_weights"):
        cmd.extend(["--metric-weights", json.dumps(payload["metric_weights"])])
    if payload.get("seed") is not None:
        cmd.extend(["--seed", str(payload["seed"])])
    # ollama 경로일 때만 모델 정보를 전달. llm_model 우선, 레거시 ollama_model 폴백.
    if evaluator == "ollama":
        llm_model = str(payload.get("llm_model") or payload.get("ollama_model") or "").strip()
        if llm_model:
            cmd.extend(["--ollama-model", llm_model])
    completed = _run_ab_validator_subprocess(cmd)
    if completed.returncode != 0:
        if _subprocess_stream_output():
            raise RuntimeError(
                f"validator 종료 코드 {completed.returncode} "
                f"({_ENV_SUBPROCESS_STREAM}=1 이라 stdout/stderr는 캡처되지 않음)"
            )
        raise RuntimeError(_format_subprocess_failure(completed, cmd))

    report_json = output_dir / f"job_{job_id}.report.json"
    partial_jsonl = output_dir / f"job_{job_id}.partial.jsonl"
    if not report_json.exists():
        candidates = sorted(output_dir.glob("*.report.json"))
        if not candidates:
            raise RuntimeError("리포트 파일이 생성되지 않았습니다.")
        report_json = candidates[0]
        partial_jsonl = output_dir / f"{report_json.stem.replace('.report', '')}.partial.jsonl"

    report_obj = json.loads(report_json.read_text(encoding="utf-8"))
    section = report_obj["report"]
    summary = {
        "primary_metric": section.get("primary_metric", "weighted"),
        "decision_reason": section.get("decision_reason"),
        "paired_interval": section.get("paired_interval"),
        "partial": section.get("overall", {}).get("count", max_personas) < max_personas,
        "final_winner": section["final_winner"],
        "overall": report_obj["report"]["overall"],
        "key_reasons": report_obj["report"]["key_reasons"],
        "runtime": report_obj.get("runtime", {}),
    }
    return report_json, partial_jsonl, summary

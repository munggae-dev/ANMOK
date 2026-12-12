"""페르소나 벡터 검색: 연령 버킷별 후보 수집 + 라운드로빈 병합."""
from __future__ import annotations

import os
import random
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any

from nemotron_ab.campaign_assets import payload_has_any_image
from nemotron_ab.persona_where import (
    _NEMOTRON_META_KEYS,
    district_exact_token,
    district_prefix_keyword,
    normalize_province,
)

AGE_BUCKETS = ("20s", "30s", "40s", "50s")
_BUCKET_QUERIES = ThreadPoolExecutor(max_workers=len(AGE_BUCKETS), thread_name_prefix="persona-search")


def age_to_bucket(age: int) -> str | None:
    if 19 <= age <= 29:
        return "20s"
    if 30 <= age <= 39:
        return "30s"
    if 40 <= age <= 49:
        return "40s"
    if 50 <= age <= 59:
        return "50s"
    return None


def bucket_age_bounds(bucket: str) -> tuple[int, int]:
    if bucket == "20s":
        return 19, 29
    if bucket == "30s":
        return 30, 39
    if bucket == "40s":
        return 40, 49
    if bucket == "50s":
        return 50, 59
    raise ValueError(f"unknown bucket: {bucket}")


def bucket_query_age_bounds(bucket: str, persona_filter: dict[str, Any]) -> tuple[int, int] | None:
    """필터 나이 범위와 버킷 구간의 교집합. 없으면 None."""
    lo_b, hi_b = bucket_age_bounds(bucket)
    age_min = int(persona_filter.get("age_min", 19))
    age_max = int(persona_filter.get("age_max", 59))
    lo = max(lo_b, age_min)
    hi = min(hi_b, age_max)
    if lo > hi:
        return None
    return lo, hi


def active_age_bucket_count(persona_filter: dict[str, Any]) -> int:
    return sum(1 for b in AGE_BUCKETS if bucket_query_age_bounds(b, persona_filter) is not None)


def chroma_where_for_bucket(persona_filter: dict[str, Any], bucket: str) -> dict[str, Any] | None:
    """버킷별 Chroma where (연령은 버킷 구간으로 한정)."""
    bounds = bucket_query_age_bounds(bucket, persona_filter)
    if bounds is None:
        return None
    lo, hi = bounds
    # The dataset stores integer ages. One indexed membership test avoids two
    # large range scans and their intersection for every bucket.
    clauses: list[dict[str, Any]] = [{"age": {"$in": list(range(lo, hi + 1))}}]
    sex = persona_filter.get("sex", "all")
    if sex != "all":
        clauses.append({"sex": sex})
    province = normalize_province(str(persona_filter.get("province", "") or ""))
    if province:
        clauses.append({"province": province})
    district = district_exact_token(persona_filter)
    if district:
        clauses.append({"district": district})
    for key in _NEMOTRON_META_KEYS:
        val = str(persona_filter.get(key, "") or "").strip()
        if val:
            clauses.append({key: val})
    return clauses[0] if len(clauses) == 1 else {"$and": clauses}


def build_retrieval_query_text(payload: dict[str, Any]) -> str:
    """Anchor the search to the context. Demographic filters run separately."""
    context = str(payload.get("context") or "").strip()
    if context:
        return context
    variants = sorted(str(payload.get(key) or "").strip() for key in ("text_a", "text_b"))
    query_text = " ".join(variants).strip()
    if payload_has_any_image(payload):
        suffix = "이미지 크리에이티브 포함"
        return f"{query_text} {suffix}".strip() if query_text else suffix
    return query_text


def filtered_age_counts(path: Path, filters: dict[str, Any]) -> dict[str, int]:
    """Count matching rows in the local, single-collection Chroma metadata store."""
    # Use the indexed integer and string values, never deserialize whole profiles.
    deadline = time.monotonic() + 2.0
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.2)) as conn:
        conn.set_progress_handler(lambda: int(time.monotonic() > deadline), 5000)
        if conn.execute("SELECT name FROM collections").fetchall() != [("marketing_personas",)]:
            raise ValueError("Unsupported collection layout")
        matches = {
            "district": district_exact_token(filters) or district_prefix_keyword(filters),
            "province": normalize_province(filters.get("province", "")),
            "occupation": str(filters.get("occupation_contains") or "").strip(),
            **{key: str(filters.get(key) or "").strip() for key in _NEMOTRON_META_KEYS},
            "sex": filters.get("sex") if filters.get("sex") != "all" else None,
        }
        clauses = []
        args = []
        for key, value in matches.items():
            if not value:
                continue
            contains = key == "occupation" or (key == "district" and not district_exact_token(filters))
            match = "instr(string_value, ?) > 0" if contains else "string_value = ?"
            clauses.append(f"SELECT id FROM embedding_metadata WHERE key = ? AND {match}")
            args.extend((key, value))
        table = "embedding_metadata age"
        if clauses:
            # Iterate only matching IDs when the filter is selective.
            table = f"({' INTERSECT '.join(clauses)}) matches CROSS JOIN {table} ON age.id=matches.id"
        counts = dict.fromkeys(AGE_BUCKETS, 0)
        args.extend((int(filters.get("age_min", 19)), int(filters.get("age_max", 59))))
        for age, count in conn.execute(
            f"SELECT age.int_value, COUNT(*) FROM {table} "
            "WHERE age.key='age' AND age.int_value BETWEEN ? AND ? GROUP BY age.int_value",
            args,
        ):
            bucket = age_to_bucket(age)
            if bucket:
                counts[bucket] += count
        return counts


def prepare_proportions(payload: dict[str, Any], path: Path) -> None:
    """Fall back to the number of included ages per band if local counts are unavailable."""
    if payload.get("sampling_mode") != "proportional":
        return
    filters = payload["persona_filter"]
    metadata = payload.setdefault("cohort", {})
    try:
        counts = filtered_age_counts(path, filters)
        if not sum(counts.values()):
            raise ValueError("No matching metadata")
    except (sqlite3.Error, OSError, ValueError):
        metadata.pop("population_counts", None)
        metadata["population_basis"] = "age_span"
    else:
        metadata.update(population_basis="filtered_db", population_counts=counts)


def _merge_candidates(per_bucket: dict, payload: dict, limit: int) -> list[dict[str, Any]]:
    if payload.get("sampling_mode") != "proportional":
        return merge_rows_round_robin(per_bucket, limit)
    metadata = payload.setdefault("cohort", {})
    weights = metadata.get("population_counts")
    if not weights:
        metadata["population_basis"] = "age_span"
        weights = {}
        for key in AGE_BUCKETS:
            bounds = bucket_query_age_bounds(key, payload["persona_filter"])
            weights[key] = bounds[1] - bounds[0] + 1 if bounds else 0

    # Largest remainder allocation. Reassign deficits only among non-full bands.
    quotas = dict.fromkeys(AGE_BUCKETS, 0)
    left = limit
    while left > 0:
        available = [b for b in AGE_BUCKETS if weights[b] and quotas[b] < len(per_bucket[b])]
        if not available:
            break
        total = sum(weights[b] for b in available)
        ratios = {b: divmod(left * weights[b], total) for b in available}
        for b in available:
            n = min(ratios[b][0], len(per_bucket[b]) - quotas[b])
            quotas[b] += n
            left -= n
        for b in sorted(available, key=lambda key: ratios[key][1], reverse=True):
            if left and quotas[b] < len(per_bucket[b]):
                quotas[b] += 1
                left -= 1
    return merge_rows_round_robin({b: per_bucket[b][:quotas[b]] for b in AGE_BUCKETS}, limit)


def clamp_retrieval_k_per_bucket(raw: Any) -> int:
    return max(20, min(500, int(raw or 80)))


def retrieval_pool_capacity(persona_filter: dict[str, Any], per_bucket_k: int) -> int:
    """버킷별 k × 활성 버킷 수 (상한)."""
    return active_age_bucket_count(persona_filter) * clamp_retrieval_k_per_bucket(per_bucket_k)


def use_legacy_single_query_retrieval() -> bool:
    return os.environ.get("PERSONA_RETRIEVE_LEGACY", "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )


def _row_passes_post_filters(row: dict[str, Any], occ_needle: str, district_kw: str) -> bool:
    if occ_needle and occ_needle not in str(row.get("occupation", "")):
        return False
    if district_kw and district_kw not in str(row.get("district", "")):
        return False
    return True


def _normalize_row(meta: dict[str, Any], doc: str, uid: str) -> dict[str, Any]:
    row = dict(meta or {})
    row["uuid"] = uid
    row["persona"] = doc
    row.setdefault("age", 0)
    row.setdefault("sex", "미상")
    row.setdefault("occupation", "미상")
    row.setdefault("province", "미상")
    row.setdefault("district", "미상")
    return row


def merge_rows_round_robin(
    per_bucket: dict[str, list[dict[str, Any]]],
    max_personas: int,
) -> list[dict[str, Any]]:
    """연령 버킷 균등 우선: 각 라운드에서 20s→30s→40s→50s 순으로 1명씩."""
    merged: list[dict[str, Any]] = []
    round_idx = 0
    while len(merged) < max_personas:
        progressed = False
        for bucket in AGE_BUCKETS:
            lst = per_bucket.get(bucket) or []
            if round_idx < len(lst) and len(merged) < max_personas:
                merged.append(lst[round_idx])
                progressed = True
        if not progressed:
            break
        round_idx += 1
    return merged[:max_personas]


def retrieve_personas_balanced_chroma(
    collection: Any,
    query_embedding: list[float],
    payload: dict[str, Any],
    *,
    max_personas: int,
    per_bucket_k: int | None = None,
) -> list[dict[str, Any]]:
    """버킷별 의미 검색 후 라운드로빈으로 max_personas 명까지 선택."""
    persona_filter = payload["persona_filter"]
    rk = clamp_retrieval_k_per_bucket(per_bucket_k if per_bucket_k is not None else payload.get("retrieval_k_per_bucket"))
    occ_needle = str(persona_filter.get("occupation_contains", "") or "").strip()
    district_kw = district_prefix_keyword(persona_filter)
    seed = int(payload.get("seed", 42))
    rng = random.Random(seed)

    def query_bucket(bucket: str) -> list[dict[str, Any]]:
        where = chroma_where_for_bucket(persona_filter, bucket)
        if where is None:
            return []
        result = collection.query(
            query_embeddings=[query_embedding],
            where=where,
            n_results=rk,
            include=["metadatas", "documents"],
        )
        ids = result.get("ids", [[]])[0]
        docs = result.get("documents", [[]])[0]
        metas = result.get("metadatas", [[]])[0]
        bucket_rows: list[dict[str, Any]] = []
        for idx, meta in enumerate(metas):
            row = _normalize_row(
                meta if isinstance(meta, dict) else {},
                docs[idx] if idx < len(docs) else "",
                ids[idx] if idx < len(ids) else f"{bucket}-{idx}",
            )
            if not _row_passes_post_filters(row, occ_needle, district_kw):
                continue
            bucket_rows.append(row)
        return bucket_rows

    # Consume in a fixed order so completion order never changes seeded sampling.
    per_bucket = dict(zip(AGE_BUCKETS, _BUCKET_QUERIES.map(query_bucket, AGE_BUCKETS), strict=True))
    for bucket_rows in per_bucket.values():
        rng.shuffle(bucket_rows)

    merged = _merge_candidates(per_bucket, payload, max_personas)
    if merged or not district_kw:
        return merged

    # district 부분일치: 기존과 같이 필터 스캔 폴백
    from nemotron_ab.persona_where import chroma_where_and

    where = chroma_where_and(persona_filter)
    offset = 0
    page = 1000
    fallback: dict[str, list[dict[str, Any]]] = {b: [] for b in AGE_BUCKETS}
    while sum(map(len, fallback.values())) < max_personas:
        got = collection.get(where=where, limit=page, offset=offset, include=["metadatas", "documents"])
        g_ids = got.get("ids") or []
        g_docs = got.get("documents") or []
        g_metas = got.get("metadatas") or []
        if not g_metas:
            break
        for idx, meta in enumerate(g_metas):
            row = _normalize_row(
                meta if isinstance(meta, dict) else {},
                g_docs[idx] if idx < len(g_docs) else "",
                g_ids[idx] if idx < len(g_ids) else f"fallback-{offset + idx}",
            )
            if not _row_passes_post_filters(row, occ_needle, district_kw):
                continue
            bucket = age_to_bucket(int(row.get("age") or 0))
            if bucket:
                fallback[bucket].append(row)
        if len(g_metas) < page:
            break
        offset += len(g_metas)
    for group in fallback.values():
        rng.shuffle(group)
    return _merge_candidates(fallback, payload, max_personas)


def retrieve_personas_balanced_langchain(
    payload: dict[str, Any],
    *,
    max_personas: int,
    per_bucket_k: int | None = None,
    **vs_kwargs: Any,
) -> list[dict[str, Any]]:
    from nemotron_ab.chroma_langchain import get_chroma_vectorstore

    persona_filter = payload["persona_filter"]
    rk = clamp_retrieval_k_per_bucket(per_bucket_k if per_bucket_k is not None else payload.get("retrieval_k_per_bucket"))
    query_text = build_retrieval_query_text(payload)
    occ_needle = str(persona_filter.get("occupation_contains", "") or "").strip()
    district_kw = district_prefix_keyword(persona_filter)
    seed = int(payload.get("seed", 42))
    rng = random.Random(seed)
    vs = get_chroma_vectorstore(**vs_kwargs)

    per_bucket: dict[str, list[dict[str, Any]]] = {b: [] for b in AGE_BUCKETS}
    for bucket in AGE_BUCKETS:
        where = chroma_where_for_bucket(persona_filter, bucket)
        if where is None:
            continue
        docs = vs.similarity_search(query_text, k=rk, filter=where)
        bucket_rows: list[dict[str, Any]] = []
        for idx, doc in enumerate(docs):
            meta = dict(doc.metadata or {})
            row = _normalize_row(
                meta,
                doc.page_content or "",
                str(meta.get("uuid") or meta.get("id") or f"lc-{bucket}-{idx}"),
            )
            if not _row_passes_post_filters(row, occ_needle, district_kw):
                continue
            bucket_rows.append(row)
        rng.shuffle(bucket_rows)
        per_bucket[bucket] = bucket_rows

    return _merge_candidates(per_bucket, payload, max_personas)

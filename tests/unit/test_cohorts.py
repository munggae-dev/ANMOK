"""Sampling invariants for matched A/B experiments."""

import json
import sqlite3
from collections import Counter

import pytest

from nemotron_ab import cohorts, db
from nemotron_ab.persona_retrieval import (
    AGE_BUCKETS,
    build_retrieval_query_text,
    prepare_proportions,
    retrieve_personas_balanced_chroma,
)


def test_retrieval_anchor_is_independent_of_variant_order():
    payload = {"context": " 가입 안내 ", "text_a": "새 소식", "text_b": "다음 소식"}
    assert build_retrieval_query_text(payload) == "가입 안내"
    assert build_retrieval_query_text({**payload, "text_b": "다른 문구"}) == "가입 안내"
    payload["context"] = ""
    swapped = dict(payload, text_a=payload["text_b"], text_b=payload["text_a"])
    assert build_retrieval_query_text(payload) == build_retrieval_query_text(swapped)
    assert payload["text_a"] in build_retrieval_query_text(payload)


class Candidates:
    def query(self, *, where, n_results, **kwargs):
        ages = where["age"]["$in"]
        return {
            "ids": [[f"{ages[0]}-{n}" for n in range(n_results)]],
            "metadatas": [[{"age": ages[0]}] * n_results],
            "documents": [[""] * n_results],
        }


def test_proportional_quotas_follow_filtered_dataset(tmp_path):
    path = tmp_path / "metadata.db"
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            CREATE TABLE collections(name TEXT);
            INSERT INTO collections VALUES ('marketing_personas');
            CREATE TABLE embedding_metadata (id INTEGER, key TEXT, int_value INTEGER, string_value TEXT);
        """)
        records = []
        ages = [19, 51] + [20] * 28 + [30] * 31 + [40] * 37 + [50] * 4
        for n, age in enumerate(ages):
            records.extend(
                [
                    (n, "age", age, None),
                    (n, "sex", None, "남자" if n % 2 else "여자"),
                    (n, "district", None, "경기-성남시 분당구"),
                    (n, "province", None, "경기"),
                    (n, "occupation", None, "앱 개발자"),
                ]
            )
        conn.executemany("INSERT INTO embedding_metadata VALUES (?,?,?,?)", records)
    payload = {"sampling_mode": "proportional", "persona_filter": {"age_min": 20, "age_max": 50}}
    prepare_proportions(payload, path)
    assert payload["cohort"]["population_basis"] == "filtered_db"
    assert list(payload["cohort"]["population_counts"].values()) == [28, 31, 37, 4]
    rows = retrieve_personas_balanced_chroma(Candidates(), [], payload, max_personas=24)
    assert Counter(r["age"] for r in rows) == {20: 7, 30: 7, 40: 9, 50: 1}
    assert len({r["uuid"] for r in rows}) == 24
    assert retrieve_personas_balanced_chroma(Candidates(), [], payload, max_personas=24) == rows
    payload["persona_filter"].update(
        sex="여자", province="경기도", district="성남시", occupation_contains="개발"
    )
    prepare_proportions(payload, path)
    assert list(payload["cohort"]["population_counts"].values()) == [14, 16, 18, 2]


def test_missing_metadata_labels_age_span_estimate(tmp_path):
    payload = {"sampling_mode": "proportional", "persona_filter": {"age_min": 20, "age_max": 50}}
    path = tmp_path / "absent"
    prepare_proportions(payload, path)
    assert not path.exists()
    assert payload["cohort"]["population_basis"] == "age_span"
    rows = retrieve_personas_balanced_chroma(Candidates(), [], payload, max_personas=31)
    assert Counter(r["age"] for r in rows) == {20: 10, 30: 10, 40: 10, 50: 1}


def _save_panel(conn, payload, rows):
    job_id = db.enqueue_job(conn, "original", payload, status="completed")
    for row in rows:
        db.insert_job_task(conn, job_id, "llm_score", {"persona_row": row, "campaign": {"text_a": "old"}})
    return job_id


def test_reuse_historical_panel_and_copy_after_original_deletion(fresh_conn, monkeypatch):
    from nemotron_ab.services import validator_runner

    monkeypatch.setattr(
        validator_runner, "_retrieve_filtered_personas", lambda *a, **kw: pytest.fail("unexpected search")
    )
    rows = [
        {"age": a, "uuid": str(a), "persona": "private fixture"} for a in (25, 39, 34, 45, 49, 47, 50, 20)
    ]
    source = {"seed": 42, "persona_filter": {"age_min": 20, "age_max": 50}, "retrieval_k_per_bucket": 25}
    jid = _save_panel(fresh_conn, source, rows)
    copy = {
        "cohort_job_id": jid,
        "text_a": "new",
        "evaluator": "mock",
        "seed": 1,
        "max_personas": 99,
        "persona_filter": {"age_min": 50, "age_max": 59},
        "sampling_mode": "proportional",
    }
    cohorts.prepare_reuse(fresh_conn, copy)
    assert copy["max_personas"] == 8 and copy["seed"] == 42 and copy["retrieval_k_per_bucket"] == 25
    assert copy["persona_filter"] == source["persona_filter"] and copy["text_a"] == "new"
    assert cohorts.select_rows(fresh_conn, copy, 8) == rows
    meta = copy["cohort"]
    assert meta["age_counts"] == dict(zip(AGE_BUCKETS, (2, 2, 3, 1), strict=True))
    assert meta["age_ranges"]["50s"] == [50, 50] and meta["source_job_id"] == jid
    assert "private fixture" not in json.dumps(copy)
    assert meta["dataset_version"] == "unknown"
    new_job = _save_panel(fresh_conn, copy, rows)
    db.delete_job(fresh_conn, jid)
    replay = {"cohort_job_id": new_job}
    cohorts.prepare_reuse(fresh_conn, replay)
    assert cohorts.select_rows(fresh_conn, replay, 8) == rows
    assert replay["cohort"]["fingerprint"] == meta["fingerprint"]
    assert replay["cohort"]["source_job_id"] == new_job


def test_reject_invalid_reuse_instead_of_resampling(fresh_conn):
    with pytest.raises(ValueError):
        cohorts.prepare_reuse(fresh_conn, {"cohort_job_id": 999})
    jid = db.enqueue_job(fresh_conn, "legacy", {"persona_filter": {}}, status="completed")
    with pytest.raises(ValueError):
        cohorts.prepare_reuse(fresh_conn, {"cohort_job_id": jid})
    bad = _save_panel(fresh_conn, {"persona_filter": {}, "cohort": {"fingerprint": "bad"}}, [{"age": 33}])
    with pytest.raises(ValueError):
        cohorts.prepare_reuse(fresh_conn, {"cohort_job_id": bad})


def test_new_search_records_fingerprint_and_sampling_mode(fresh_conn, monkeypatch):
    from nemotron_ab.services import validator_runner

    rows = [{"age": 27, "uuid": "first"}, {"age": 37, "uuid": "second"}]
    monkeypatch.setattr(validator_runner, "_retrieve_filtered_personas", lambda *a, **kw: rows)
    payload = {"persona_filter": {}, "sampling_mode": "balanced"}
    assert cohorts.select_rows(fresh_conn, payload, 24) == rows
    meta = payload["cohort"]
    assert meta["size"] == 2 and meta["source_job_id"] is None
    assert meta["sampling_mode"] == "balanced"
    assert len(meta["fingerprint"]) == 64


def test_population_estimate_includes_every_selected_filter(tmp_path, monkeypatch):
    from backend.services import population_estimate as estimator

    monkeypatch.setattr(estimator, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(estimator.chromadb, "PersistentClient", lambda **kw: pytest.fail("unexpected scan"))
    directory = tmp_path / "persona_db"
    directory.mkdir()
    filters = {
        "age_min": 20,
        "age_max": 50,
        "province": "경기도",
        "district": "성남시",
        "occupation_contains": "개발",
        "sex": "여자",
        "education_level": "4년제 대학교",
        "military_status": "현역",
        "marital_status": "미혼",
        "housing_type": "아파트",
        "family_type": "혼자 거주",
    }
    data = {k: v for k, v in filters.items() if k not in ("age_min", "age_max", "occupation_contains")}
    data.update(district="경기-성남시 분당구", province="경기", occupation="앱 개발자")
    with sqlite3.connect(directory / "chroma.sqlite3") as conn:
        conn.executescript("""
            CREATE TABLE collections(name TEXT);
            INSERT INTO collections VALUES ('marketing_personas');
            CREATE TABLE embedding_metadata (id INTEGER, key TEXT, int_value INTEGER, string_value TEXT);
        """)
        for i, mismatch in enumerate([None, "age", *data]):
            row = (i, "age", 51 if mismatch == "age" else 37, None)
            conn.execute("INSERT INTO embedding_metadata VALUES (?,?,?,?)", row)
            conn.executemany(
                "INSERT INTO embedding_metadata VALUES (?,?,?,?)",
                [(i, k, None, "다름" if k == mismatch else v) for k, v in data.items()],
            )
    assert estimator.estimate_population_size(filters) == {"count": 1, "capped": False, "scanned": 1}
    assert estimator.estimate_population_size(dict(filters, province=""))["count"] == 2
    assert estimator.estimate_population_size(dict(filters, occupation_contains="승무원"))["count"] == 0


def test_population_fallback_respects_district_and_occupation(monkeypatch, tmp_path):
    from backend.services import population_estimate as estimator

    class CandidateDB:
        def get_collection(self, *, name):
            return self

        def get(self, *, where, include, **kwargs):
            assert {"sex": "여자"} in where["$and"]
            assert {"family_type": "혼자 거주"} in where["$and"]
            assert "metadatas" in include
            return {
                "metadatas": [
                    {"occupation": "앱 개발자", "district": "경기-성남시 분당구"},
                    {"occupation": "앱 개발자", "district": "경기-수원시"},
                    {"occupation": "교사", "district": "경기-성남시 분당구"},
                ]
            }

    monkeypatch.setattr(estimator, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(estimator.chromadb, "PersistentClient", lambda **kw: CandidateDB())
    filters = {
        "age_min": 20,
        "age_max": 30,
        "district": "성남시",
        "occupation_contains": "개발",
        "sex": "여자",
        "family_type": "혼자 거주",
    }
    assert estimator.estimate_population_size(filters) == {"count": 1, "capped": False, "scanned": 3}


@pytest.mark.parametrize("backend", ["", "langchain_chroma"])
def test_proportional_overrides_legacy_single_query(backend, monkeypatch, tmp_path):
    from types import SimpleNamespace

    from nemotron_ab import chroma_langchain
    from nemotron_ab.services import validator_runner as vr

    class FakeStore(Candidates):
        def get_collection(self, *, name):
            return self

        def similarity_search(self, text, *, k, filter):
            response = self.query(where=filter, n_results=k)
            return [SimpleNamespace(metadata=m, page_content="") for m in response["metadatas"][0]]

    monkeypatch.setenv("PERSONA_RETRIEVE_LEGACY", "1")
    monkeypatch.setenv("PERSONA_RETRIEVE_BACKEND", backend)
    monkeypatch.setattr(vr, "ROOT_DIR", tmp_path)
    monkeypatch.setattr(vr.chromadb, "PersistentClient", lambda **kw: FakeStore())
    monkeypatch.setattr(vr, "_embed_query", lambda q: [0.5])
    monkeypatch.setattr(chroma_langchain, "get_chroma_vectorstore", lambda **kw: FakeStore())
    p = {"sampling_mode": "proportional", "persona_filter": {"age_min": 20, "age_max": 50}}
    rows = vr._retrieve_filtered_personas(p, 31)
    assert Counter(r["age"] for r in rows) == {20: 10, 30: 10, 40: 10, 50: 1}


@pytest.mark.parametrize(
    ("province", "district", "expected"),
    [
        ("", "", ""),
        ("", "성남시", "성남시"),
        ("경기도", "성남시", "경기-성남시"),
        ("경기도", "경기-성남시 분당구", "경기-성남시 분당구"),
        ("서울", "강남구", "서울-강남구"),
        ("서울", "", ""),
    ],
)
def test_district_normalization(province, district, expected):
    from nemotron_ab.persona_where import district_prefix_keyword

    assert district_prefix_keyword({"province": province, "district": district}) == expected


def test_proportional_handles_exhausted_candidates_and_metadata_fallback(tmp_path):
    payload = {
        "sampling_mode": "proportional",
        "persona_filter": {"age_min": 20, "age_max": 50},
        "cohort": {
            "population_counts": {"20s": 1000, "30s": 2, "40s": 2, "50s": 2},
            "population_basis": "filtered_db",
        },
    }
    rows = retrieve_personas_balanced_chroma(Candidates(), [], payload, max_personas=24, per_bucket_k=20)
    assert len(rows) == 24 and sum(r["age"] == 20 for r in rows) == 20
    prepare_proportions(payload, tmp_path / "no-db")
    assert payload["cohort"] == {"population_basis": "age_span"}


def test_district_fallback_keeps_age_distribution():
    class DistrictCandidates:
        def query(self, **kwargs):
            return {"ids": [[]], "metadatas": [[]], "documents": [[]]}

        def get(self, **kwargs):
            return {"metadatas": [{"age": age, "district": "서울-강남구"} for age in [25] * 12 + [35] * 12]}

    payload = {
        "sampling_mode": "proportional",
        "persona_filter": {"age_min": 20, "age_max": 39, "district": "강남구"},
    }
    rows = retrieve_personas_balanced_chroma(DistrictCandidates(), [], payload, max_personas=8)
    assert Counter(r["age"] for r in rows) == {25: 4, 35: 4}

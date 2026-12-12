"""Time-limited ownership for preparation, legacy runs and individual queue tasks."""

import logging
import threading
import time
from contextlib import contextmanager
from uuid import uuid4

TTL = 120


def assign(conn, job_id, task_ids=(0,)):
    # task 0 denotes work without a task row (preparation or legacy execution).
    owner = uuid4().hex
    expiry = time.time() + TTL
    conn.executemany(
        "INSERT INTO work_leases(job_id, task_id, owner, expires_at) VALUES(?,?,?,?)",
        [(job_id, tid, owner, expiry) for tid in task_ids],
    )


@contextmanager
def maintain(conn, job_id, task_id=0):
    from nemotron_ab import db
    from nemotron_ab.queue_worker import _resolve_worker_target

    target = _resolve_worker_target(conn)
    row = conn.execute("SELECT owner FROM work_leases WHERE job_id=? AND task_id=?", (job_id, task_id)).fetchone()
    if not row or not target:
        yield
        return

    owner = row["owner"]
    stop = threading.Event()

    def renew():
        while not stop.wait(TTL / 4):
            try:
                heart = db.get_conn(target)
                try:
                    changed = heart.execute(
                        "UPDATE work_leases SET expires_at=? WHERE owner=? AND expires_at>?",
                        (time.time() + TTL, owner, time.time()),
                    )
                    heart.commit()
                    if changed.rowcount == 0:
                        break
                finally:
                    heart.close()
            except Exception:
                logging.getLogger(__name__).warning("Lease renewal failed for job %s", job_id)

    thread = threading.Thread(target=renew, name="task-heartbeat", daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=1)


def track_unowned(conn, now):
    # Give in-flight rows inherited from a pre-lease schema a full grace period.
    missing = conn.execute(
        "SELECT t.job_id, t.id FROM job_tasks t JOIN jobs j ON j.id=t.job_id "
        "WHERE j.status IN ('running','pending') AND t.status='running' "
        "AND NOT EXISTS(SELECT 1 FROM work_leases l WHERE l.job_id=t.job_id AND l.task_id=t.id) "
        "UNION SELECT j.id,0 FROM jobs j WHERE j.status IN ('preparing','running') "
        "AND NOT EXISTS(SELECT 1 FROM job_tasks t WHERE t.job_id=j.id) "
        "AND NOT EXISTS(SELECT 1 FROM work_leases l WHERE l.job_id=j.id)"
    ).fetchall()
    if missing:
        conn.executemany(
            "INSERT INTO work_leases(job_id,task_id,owner,expires_at) VALUES(?,?,?,?) "
            "ON CONFLICT(job_id,task_id) DO NOTHING",
            [(r[0], r[1], "legacy", now + TTL) for r in missing],
        )
        conn.commit()


def recover_expired(conn, *, now=None):
    """Settle interrupted jobs. Never replay requests whose delivery cannot be established."""
    from nemotron_ab import db
    from nemotron_ab.job_tasks_worker import try_finalize_job

    now = time.time() if now is None else now
    track_unowned(conn, now)
    candidates = conn.execute(
        "SELECT DISTINCT job_id FROM work_leases WHERE expires_at<=? "
        "UNION SELECT j.id FROM jobs j WHERE j.status IN ('running','pending') "
        "AND EXISTS(SELECT 1 FROM job_tasks WHERE job_id=j.id) "
        "AND NOT EXISTS(SELECT 1 FROM job_tasks WHERE job_id=j.id AND status IN ('running','pending'))",
        (now,),
    ).fetchall()
    conn.commit()
    for row in candidates:
        jid = int(row[0])
        try:
            db._begin_immediate(conn)
            job = db.fetch_job(conn, jid)
            if job is None or job["status"] in ("completed", "failed"):
                conn.rollback()
                continue
            expired = conn.execute(
                "SELECT task_id FROM work_leases WHERE job_id=? AND expires_at<=?", (jid, now)
            ).fetchall()
            for item in expired:
                tid = int(item[0])
                removed = conn.execute(
                    "DELETE FROM work_leases WHERE job_id=? AND task_id=? AND expires_at<=?", (jid, tid, now)
                )
                if not removed.rowcount:
                    continue
                if tid == 0:
                    db.fail_job(conn, jid, "작업 준비 또는 실행이 중단됐습니다. 입력을 확인하고 다시 실행하세요.")
                    db.add_notification(conn, jid, "error", f"작업 #{jid} 중단", "작업이 중단되어 종료했습니다.")
                    break
                conn.execute(
                    "UPDATE decision_calls SET status='unknown' WHERE task_id=? AND status='sending'", (tid,)
                )
                conn.execute(
                    "UPDATE job_tasks SET status='failed', finished_at=CURRENT_TIMESTAMP, "
                    "error_message='워커 중단으로 완료를 확인하지 못했습니다. 자동 재전송하지 않았습니다.' "
                    "WHERE id=? AND status='running'", (tid,)
                )
            conn.commit()
            try_finalize_job(conn, jid)
        except Exception:
            conn.rollback()
            logging.getLogger(__name__).exception("Could not settle interrupted job %s", jid)
    return len(candidates)

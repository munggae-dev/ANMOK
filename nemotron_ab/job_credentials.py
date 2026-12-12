"""Protect queued API credentials separately from the public job payload."""

import os
import tempfile

from cryptography.fernet import Fernet

from nemotron_ab import db


def _cipher() -> Fernet:
    directory = db.default_sqlite_path().parent / ".nemotron-secrets"
    directory.mkdir(mode=0o700, exist_ok=True, parents=True)
    path = directory / "queue.key"
    if not path.exists():
        # Publish a fully written key atomically when API processes start concurrently.
        with tempfile.NamedTemporaryFile(dir=directory) as temp:
            temp.write(Fernet.generate_key())
            temp.flush()
            try:
                os.link(temp.name, path)
            except FileExistsError:
                pass
    return Fernet(path.read_bytes())


def seal_key(credential: str) -> str:
    return _cipher().encrypt(credential.encode("ascii")).decode("ascii")


def load_job_key(conn: db.ConnectionLike, job_id: int) -> str:
    row = conn.execute("SELECT ciphertext FROM job_credentials WHERE job_id=?", (job_id,)).fetchone()
    if not row:
        raise ValueError("이 작업의 OpenAI API 키를 찾지 못했습니다.")
    return _cipher().decrypt(row[0].encode("ascii")).decode("ascii")

"""FastAPI 앱 팩토리."""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.routers import health, jobs, meta, notifications
from nemotron_ab.services.validator_runner import warm_local_retrieval


@asynccontextmanager
async def lifespan(app: FastAPI):
    warmup = asyncio.create_task(asyncio.to_thread(warm_local_retrieval))
    try:
        yield
    finally:
        await warmup


def create_app() -> FastAPI:
    application = FastAPI(title="Nemotron Marketing API", version="0.1.0", lifespan=lifespan)
    origins = os.environ.get(
        "CORS_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000",
    ).split(",")
    application.add_middleware(
        CORSMiddleware,
        allow_origins=[o.strip() for o in origins if o.strip()],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    application.include_router(health.router)
    application.include_router(meta.router)
    application.include_router(jobs.router)
    application.include_router(notifications.router)
    return application

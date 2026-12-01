"""Modal entry points for the LiFlow fallback analysis worker."""

import os
from pathlib import Path
import subprocess

import modal
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field


APP_DIR = Path(__file__).resolve().parent
TICKET_PATTERN = r"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"

app = modal.App("liflow-analysis-worker")
worker_image = modal.Image.from_dockerfile(
    APP_DIR / "Dockerfile", context_dir=APP_DIR, add_python="3.12"
).uv_pip_install("fastapi[standard]")
intake_secret = modal.Secret.from_name("liflow-analysis-modal-intake")
worker_secret = modal.Secret.from_name("liflow-analysis-modal-worker")


class DispatchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticket: str = Field(pattern=TICKET_PATTERN)


def node(script, ticket, timeout):
    env = {
        **os.environ,
        "APPLIANCE_CARE_ANALYSIS_ROUTING": "northflank-modal",
        "APPLIANCE_CARE_HOSTED_WORKER_PROVIDER": "modal",
    }
    # Modal ignores the Dockerfile's USER directive.
    subprocess.run(
        ["node", script, ticket],
        cwd="/app",
        env=env,
        user="node",
        group="node",
        extra_groups=[],
        check=True,
        timeout=timeout,
    )


@app.function(image=worker_image, secrets=[worker_secret], cpu=3, memory=4096,
              timeout=1280, retries=0, max_containers=4, scaledown_window=5)
def run_worker(ticket: str):
    try:
        node("src/analysis-worker.mjs", ticket, timeout=1260)
    except (subprocess.SubprocessError, OSError):
        raise RuntimeError("Analysis worker stopped") from None


@app.function(image=worker_image, secrets=[intake_secret], timeout=30, scaledown_window=5)
@modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
def dispatch(data: DispatchInput):
    try:
        node("src/analysis-modal-intake.mjs", data.ticket, timeout=20)
        call = run_worker.spawn(data.ticket)
    except (subprocess.SubprocessError, OSError):
        raise HTTPException(status_code=503, detail="Dispatch confirmation unavailable") from None
    return {"call_id": call.object_id}

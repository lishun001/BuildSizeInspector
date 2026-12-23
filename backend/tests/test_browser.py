"""Playwright + 真实 Vite/API/PostgreSQL/Redis/prefork；不 mock 业务响应。"""

import hashlib
import json
import os
import signal
import socket
import subprocess
import threading
import time
import uuid
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

import pytest
from sqlalchemy import update
from sqlalchemy.orm import Session
from test_async_pipeline import publisher, require_services, worker
from test_ci_pipeline import live_api, rewrite
from test_pipeline import Harness, result, run, submission, submit
from test_pipeline import pipeline as pipeline
from test_retention import age

from buildsize.db.models import User
from buildsize.jobs.dispatcher import dispatch_once

ROOT = Path(__file__).resolve().parents[2]
ICON_COPIES = {
    "1" * 32: "Packages/com.example.menu/UI/徽章.png",
    "2" * 32: "Assets/Store/Icons/徽章.png",
}


def bundle_report(bundle_path: str, content: bytes, sizes: dict[str, int]) -> dict[str, dict]:
    report = json.loads((ROOT / "examples/unity-report.json").read_text())
    report.pop("run_id")
    for index, (guid, path) in enumerate(ICON_COPIES.items(), start=1):
        report["containers"].append(
            {
                "container_index": index,
                "short_path": guid,
                "overhead_bytes": 0,
                "entries": [
                    {
                        "record_index": n,
                        "source_guid": guid,
                        "source_path": path,
                        "asset_type": kind,
                        "packed_bytes": 512,
                    }
                    for n, kind in enumerate(["UnityEngine.Sprite", "UnityEngine.Texture2D"])
                ],
            }
        )
    report["asset_bundles"] = [
        {
            "source": "yooasset",
            "name": "ui.bundle",
            "apk_path": bundle_path,
            "content_sha256": hashlib.sha256(content).hexdigest(),
            "asset_paths": [*sizes, "Assets/UI/Unknown.prefab"],
            "asset_packed_bytes": sizes,
        },
        {
            "source": "yooasset",
            "name": "same-paths.bundle",
            "apk_path": "assets/yoo/GamePackage/same-paths.bundle",
            "content_sha256": hashlib.sha256(b"peak-" + content).hexdigest(),
            "asset_paths": ["Assets/UI/PeakLevel.png"],
        },
    ]
    return {"unity_report": report}


def test_real_browser_flows(pipeline: Harness, monkeypatch):
    require_services()
    h = pipeline
    with Session(h.engine) as db, db.begin():
        db.execute(update(User).where(User.username == "admin").values(can_manage_ai=True))
    if os.getenv("BUILDSIZE_LIVE_AI_TEST") != "1":
        monkeypatch.delenv("BUILDSIZE_AI_MODEL", raising=False)
        monkeypatch.delenv("BUILDSIZE_AI_API_KEY", raising=False)
    executable = os.getenv("BUILDSIZE_BROWSER_EXECUTABLE")
    if not executable:
        candidate = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        executable = str(candidate) if candidate.is_file() else None
    if not executable and not os.getenv("BUILDSIZE_PLAYWRIGHT_INSTALLED"):
        pytest.skip("NOT_VERIFIED：设置浏览器路径或按前端说明安装 Chromium")
    base_bundle_path = f"assets/yoo/GamePackage/ui_{'a' * 32}.bundle"
    base_bundle_content = b"old-bundle"
    base_entries = {
        **{f"assets/bin/Data/{guid}": b"icon" * 4096 for guid in ICON_COPIES},
        "assets/base": b"a" * (1024 * 1024),
        "classes.dex": b"dex",
        "assets/stable.bundle": b"bundle",
        base_bundle_path: base_bundle_content,
        "assets/yoo/GamePackage/same-paths.bundle": b"peak-" + base_bundle_content,
    }
    first, job = submit(
        h,
        *submission(
            "browser-base",
            base_entries,
            age=45 * 24 * 60,
            reports=bundle_report(
                base_bundle_path,
                base_bundle_content,
                {"Assets/Scenes/Main.unity": 1048576, "Assets/UI/OldMenu.prefab": 65536},
            ),
        ),
    )
    run(h, job)
    age(h, first, days=45)
    # other-game 构建 ID 用于跨项目拒绝：直接初始化到另一个项目，不授予 viewer。
    foreign_manifest, _ = submission("browser-foreign")
    foreign_manifest["project_key"] = "other-game"
    foreign = h.client.post(
        "/api/v1/projects/other-game/builds",
        json=foreign_manifest,
        headers={**h.other_headers, "Idempotency-Key": foreign_manifest["run_id"]},
    )
    assert foreign.status_code == 201
    foreign_id = foreign.json()["build_id"]
    path = "assets/<img src=x onerror=globalThis.__xss=1>.bin"
    target_bundle_path = f"assets/yoo/GamePackage/ui_{'b' * 32}.bundle"
    target_bundle_content = b"new-bundle-and-content"
    target_entries = {
        **{f"assets/bin/Data/{guid}": b"icon" * 4096 for guid in ICON_COPIES},
        path: b"a" * 100,
        "classes.dex": b"dex",
        "assets/stable.bundle": b"bundle",
        "assets/custom-packed": b"UnityFS\0bundle",
        target_bundle_path: target_bundle_content,
        "assets/yoo/GamePackage/same-paths.bundle": b"peak-" + target_bundle_content,
        "kotlin/kotlin.kotlin_builtins": b"kotlin",
        "lib/arm64-v8a/native.so": b"native",
        **{f"assets/page-{index:02}.bin": b"x" for index in range(30)},
    }
    manifest, payloads = submission(
        "browser-target",
        target_entries,
        age=60,
        reports={
            "git_changes": {},
            **bundle_report(
                target_bundle_path,
                target_bundle_content,
                {"Assets/Scenes/Main.unity": 1572864, "Assets/UI/NewMenu.prefab": 103},
            ),
        },
    )
    metadata = json.loads(payloads["build_meta"])
    metadata["repositories"][0].update(revision="3" * 40, dirty=True)
    rewrite(manifest, payloads, "build_meta", metadata)
    path_in_git = "Demo/Assets/Scenes/Main.unity"
    rewrite(
        manifest,
        payloads,
        "git_changes",
        dict(
            schema_version=1,
            run_id=manifest["run_id"],
            requested_base_build_id=first,
            warnings=[],
            repositories=[
                dict(
                    repo_key="game",
                    base_revision="1" * 40,
                    head_revision="3" * 40,
                    range_status="complete",
                    is_ancestor=True,
                    commit_ids=["3" * 40],
                    changes=[
                        dict(
                            status="M",
                            old_path=path_in_git,
                            new_path=path_in_git,
                            old_blob=None,
                            new_blob=None,
                            source_guid=None,
                        )
                    ],
                )
            ],
        ),
    )
    paths = {}
    for role, raw in payloads.items():
        target = h.tmp_path / (role + ".bin")
        target.write_bytes(raw)
        paths[role] = str(target)
    fixture = h.tmp_path / "browser.json"
    fixture.write_text(
        json.dumps(
            {
                "manifest": manifest,
                "paths": paths,
                "path": path,
                "foreign": foreign_id,
                "first_comparison": result(h, first)["result"]["comparison_id"],
            }
        )
    )
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    queue = "bsi_browser_" + uuid.uuid4().hex
    stop = threading.Event()
    errors = []
    publish = publisher(h, queue)

    def dispatch():
        while not stop.is_set():
            try:
                dispatch_once(h.engine, h.config, publish)
            except Exception:
                errors.append("DISPATCH_FAILED")
                return
            stop.wait(0.1)

    with live_api(h, public_origin=origin) as api_origin, worker(h, queue, pool="prefork"):
        environment = {
            **{
                key: value
                for key, value in os.environ.items()
                if key not in {"BUILDSIZE_AI_API_KEY", "ANTHROPIC_AUTH_TOKEN"}
            },
            "BUILDSIZE_DEV_API_ORIGIN": api_origin,
            "BUILDSIZE_BROWSER_ORIGIN": origin,
            "BUILDSIZE_BROWSER_FIXTURE": str(fixture),
            "BUILDSIZE_BROWSER_PASSWORD": "fixture-admin-only-password",
            "BUILDSIZE_BROWSER_VIEWER_PASSWORD": "fixture-viewer-only-password",
            "BUILDSIZE_BROWSER_SCREENSHOT": str(ROOT / ".buildsize/web-desktop.png"),
        }
        if executable:
            environment["BUILDSIZE_BROWSER_EXECUTABLE"] = executable
        process = subprocess.Popen(
            [
                "pnpm",
                "--dir",
                str(ROOT / "frontend"),
                "exec",
                "vite",
                *(["preview"] if os.getenv("BUILDSIZE_BROWSER_DIST") == "1" else []),
                "--port",
                str(port),
                "--strictPort",
            ],
            env=environment,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        thread = threading.Thread(target=dispatch, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 15
            while True:
                try:
                    with urlopen(origin, timeout=0.2) as response:
                        assert response.status == 200
                    break
                except (URLError, TimeoutError):
                    assert process.poll() is None and time.monotonic() < deadline, "Vite 未能启动"
                    time.sleep(0.05)
            (ROOT / ".buildsize/browser-preview.json").write_text(json.dumps({"url": origin}))
            completed = subprocess.run(
                ["pnpm", "--dir", str(ROOT / "frontend"), "test:e2e"],
                env=environment,
                capture_output=True,
                text=True,
                timeout=120,
            )
            assert completed.returncode == 0, completed.stdout + completed.stderr
            assert not errors
        finally:
            stop.set()
            thread.join(timeout=5)
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()

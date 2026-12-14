import hashlib
import json
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_pipeline import ROOT, Harness, admin_login, init, put, result, run, submission, submit
from test_pipeline import pipeline as pipeline

from buildsize.db.models import ArtifactBlob, AuditEvent, Build, BuildArtifact, Job, Project
from buildsize.domain.errors import BuildSizeError
from buildsize.services.common import now
from buildsize.services.retention import maintenance


def approved(value):
    return {k: v for k, v in value.items() if k != "mode"}


def age(h, build_id, days=400):
    with Session(h.engine) as db:
        build = db.get(Build, uuid.UUID(build_id))
        build.created_at = now() - timedelta(days=days)
        for blob in db.scalars(select(ArtifactBlob)):
            blob.created_at = now() - timedelta(days=days)
        db.commit()


def test_dry_run_shared_blob_and_two_phase_cleanup(pipeline: Harness):
    h = pipeline
    manifest, payloads = submission("one")
    first = init(h, manifest).json()["build_id"]
    assert put(h, first, "apk", payloads["apk"]).status_code == 201
    other, _ = submission("two")
    other["artifacts"][0] = dict(manifest["artifacts"][0])
    second = init(h, other).json()["build_id"]
    assert put(h, second, "apk", payloads["apk"]).status_code == 201
    age(h, first)
    age(h, second)
    with Session(h.engine) as db:
        build = db.get(Build, uuid.UUID(second))
        build.pinned = True
        first_row = db.scalar(
            select(BuildArtifact).where(BuildArtifact.build_id == uuid.UUID(first))
        )
        blob = db.get(ArtifactBlob, first_row.blob_id)
        key = blob.storage_key
        db.get(Build, uuid.UUID(first)).upload_expires_at = now() - timedelta(days=1)
        db.commit()
    plan = maintenance(h.engine, h.config, "demo-game")
    assert plan["mode"] == "dry_run" and plan["expire_artifacts"] and not plan["delete_blobs"]
    assert (h.config.blob_root / key).exists()
    applied = maintenance(h.engine, h.config, "demo-game", approved(plan))
    assert not applied["mark_blobs"]
    with Session(h.engine) as db:
        build = db.get(Build, uuid.UUID(second))
        build.pinned = False
        build.upload_expires_at = now() - timedelta(days=1)
        db.commit()
    plan = maintenance(h.engine, h.config, "demo-game")
    assert plan["mark_blobs"] and not plan["delete_blobs"]
    maintenance(h.engine, h.config, "demo-game", approved(plan))
    assert (h.config.blob_root / key).exists()
    with Session(h.engine) as db:
        blob = db.scalar(select(ArtifactBlob))
        blob.gc_marked_at = now() - timedelta(days=2)
        db.commit()
    plan = maintenance(h.engine, h.config, "demo-game")
    assert plan["delete_blobs"]
    maintenance(h.engine, h.config, "demo-game", approved(plan))
    assert not (h.config.blob_root / key).exists()
    assert (
        h.client.get(
            f"/api/v1/builds/{first}/artifacts/apk/download", headers=h.headers
        ).status_code
        == 410
    )
    with Session(h.engine) as db:
        assert {"retention.plan", "retention.apply"} <= set(db.scalars(select(AuditEvent.action)))


def test_current_fixed_and_pin_protect_and_changed_plan_rejected(pipeline: Harness):
    h = pipeline
    first, job = submit(h, *submission("analyzed"))
    run(h, job)
    age(h, first)
    plan = maintenance(h.engine, h.config, "demo-game")
    assert first in plan["protected_builds"] and not plan["expire_artifacts"]
    manifest, payloads = submission("upload")
    second = init(h, manifest).json()["build_id"]
    put(h, second, "apk", payloads["apk"])
    age(h, second)
    with Session(h.engine) as db:
        build = db.get(Build, uuid.UUID(second))
        build.upload_expires_at = now() - timedelta(days=1)
        db.commit()
    plan = maintenance(h.engine, h.config, "demo-game")
    from dataclasses import replace

    with pytest.raises(BuildSizeError, match="保护状态"):
        maintenance(
            h.engine,
            replace(h.config, blob_root=h.tmp_path / "different-volume"),
            "demo-game",
            approved(plan),
        )
    with Session(h.engine) as db:
        db.get(Build, uuid.UUID(second)).pinned = True
        db.commit()
    with pytest.raises(BuildSizeError, match="保护状态"):
        maintenance(h.engine, h.config, "demo-game", approved(plan))
    with Session(h.engine) as db:
        db.get(Build, uuid.UUID(second)).pinned = False
        db.get(Project, h.project_id).fixed_baseline_id = uuid.UUID(second)
        db.commit()
    assert second in maintenance(h.engine, h.config, "demo-game")["protected_builds"]
    assert result(h, first)["result"]["apk"]["apk_file_bytes"] > 0


def test_stale_temps_keep_active_upload_and_reject_links(pipeline: Harness):
    import os

    from buildsize.services.retention import temporary_maintenance

    h = pipeline
    root = h.config.blob_root / ".tmp"
    root.mkdir(parents=True, exist_ok=True)
    path = root / "tmpabcdefgh.part"
    path.write_bytes(b"partial")
    os.utime(path, (0, 0))
    external = h.tmp_path / "must-keep"
    external.write_bytes(b"keep")
    (root / "tmpabcd1234.part").symlink_to(external)
    fresh = root / "tmpabcdefgh.part2"
    fresh.write_bytes(b"not managed")
    plan = temporary_maintenance(h.engine, h.config)
    assert [row["name"] for row in plan["files"]] == [path.name]
    assert path.exists()
    temporary_maintenance(h.engine, h.config, approved(plan))
    assert not path.exists() and external.read_bytes() == b"keep" and fresh.exists()


def test_pin_api_scope_and_diagnostics(pipeline: Harness):
    h = pipeline
    bid, job = submit(h, *submission("pin"))
    run(h, job)
    path = f"/api/v1/builds/{bid}/pin"
    assert h.client.put(path, json={"pinned": True}, headers=h.headers).status_code == 404
    web = admin_login(h)
    assert h.client.put(path, json={"pinned": True}, headers=web).status_code == 200
    assert result(h, bid)["pinned"] is True
    assert h.client.get("/api/v1/projects/demo-game/diagnostics").json()["jobs"]["SUCCEEDED"] == 1
    assert h.client.put(path, json={"pinned": False}, headers={}).status_code == 403
    admin_login(h, "viewer")
    assert h.client.get("/api/v1/projects/demo-game/diagnostics").status_code == 404


def test_only_unreferenced_old_indices_expire(pipeline: Harness):
    from buildsize.db.models import AnalysisRevision, ApkEntryRow

    h = pipeline
    bid, job = submit(h, *submission("index"))
    run(h, job)
    with Session(h.engine) as db:
        old = AnalysisRevision(
            build_id=uuid.UUID(bid),
            input_sha256="a" * 64,
            parser_version="old",
            status="READY",
            created_at=now() - timedelta(days=400),
            summary={},
        )
        db.add(old)
        db.flush()
        rid = str(old.id)
        db.add(
            ApkEntryRow(
                revision_id=old.id,
                entry_index=0,
                raw_path="old",
                normalized_path="old",
                path_hash=hashlib.sha256(b"old").hexdigest(),
                is_directory=False,
                compressed_bytes=1,
                uncompressed_bytes=1,
                compression_method=0,
                crc32=0,
                content_sha256="a" * 64,
                category="other",
            )
        )
        db.commit()
    plan = maintenance(h.engine, h.config, "demo-game")
    assert rid in plan["expire_indices"]
    maintenance(h.engine, h.config, "demo-game", approved(plan))
    assert (
        h.client.get(
            f"/api/v1/builds/{bid}/entries?revision_id={rid}", headers=h.headers
        ).status_code
        == 409
    )
    assert h.client.get(f"/api/v1/builds/{bid}/entries", headers=h.headers).json()["items"]


STORAGE = "/api/v1/projects/demo-game/storage"
OLD_APKS = {"scope": "old_apks", "days": 30}
POLICY = {"scope": "retention"}


def analyzed(h, number, minutes, data=None, reports=None):
    manifest, files = submission(
        number, {"assets/payload": number.encode()}, age=minutes, reports=reports
    )
    if data is not None:
        files["apk"] = data
        manifest["artifacts"][0].update(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
    bid, job = submit(h, manifest, files)
    run(h, job)
    age(h, bid)
    return bid, files


def test_storage_only_counts_this_projects_existing_files_once(pipeline: Harness):
    h = pipeline
    admin_login(h, "viewer")
    assert h.client.get(STORAGE).json()["total_bytes"] == 0
    first, files = analyzed(h, "first", 120)
    _, second = analyzed(h, "second", 60, files["apk"])
    with Session(h.engine) as db:
        foreign = db.scalar(select(Project).where(Project.key == "other-game"))
        db.add(
            ArtifactBlob(project_id=foreign.id, sha256="a" * 64, bytes=9999, storage_key="other")
        )
        db.commit()
    usage = h.client.get(STORAGE).json()
    assert usage["apk_bytes"] == len(files["apk"])
    assert usage["total_bytes"] == sum(map(len, files.values())) + len(second["build_meta"])
    assert usage["file_count"] == 3 and usage["missing_count"] == 0
    assert h.client.get(STORAGE.replace("demo-game", "other-game")).status_code == 404
    assert h.client.get(STORAGE, headers=h.headers).status_code == 404
    web = admin_login(h)
    preview = h.client.post(STORAGE + "/preview", headers=web, json=OLD_APKS).json()
    assert preview["expire_artifacts"] == preview["mark_bytes"] == 0
    assert result(h, first)["artifacts"][0]["expired_at"] is None
    with Session(h.engine) as db:
        blob = db.scalar(select(ArtifactBlob).where(ArtifactBlob.bytes == len(files["apk"])))
        (h.config.blob_root / blob.storage_key).unlink()
    usage = h.client.get(STORAGE).json()
    assert usage["missing_count"] == 1 and usage["file_count"] == 2
    analyzed(h, "latest", 5)
    preview = h.client.post(STORAGE + "/preview", headers=web, json=OLD_APKS).json()
    assert preview["missing_count"] == 1
    assert preview["mark_blobs"] == preview["mark_bytes"] == 0


def test_admin_old_apk_plan_preserves_reports_history_and_comparison(pipeline: Harness):
    h = pipeline
    report = json.loads((ROOT / "examples/unity-report.json").read_bytes())
    report.pop("run_id")
    old, files = analyzed(h, "old", 120, reports={"unity_report": report})
    new, _ = analyzed(h, "new", 60)
    before = result(h, old)
    comparison = "/api/v1/comparisons/" + result(h, new)["result"]["comparison_id"]
    web = admin_login(h)
    total = h.client.get(STORAGE).json()["total_bytes"]

    def preview():
        response = h.client.post(STORAGE + "/preview", headers=web, json=OLD_APKS)
        assert response.status_code == 200
        return response.json()

    def apply(value):
        return h.client.post(STORAGE + "/apply/" + value["plan_id"], headers=web, json=OLD_APKS)

    assert (
        h.client.post(STORAGE + "/preview", headers=web, json=POLICY).json()["expire_artifacts"]
        == 0
    )
    plan = preview()
    assert plan["expire_artifacts"] == 1 and plan["mark_bytes"] == len(files["apk"])
    assert plan["delete_bytes"] == 0 and plan["builds"][0]["build_id"] == old
    assert "storage_key" not in str(plan) and "storage_identity" not in str(plan)
    url = f"/api/v1/builds/{old}/artifacts/"
    assert h.client.get(url + "apk/download").content == files["apk"]
    assert apply(plan).status_code == 200
    assert apply(plan).status_code == 409
    usage = h.client.get(STORAGE).json()
    assert usage["total_bytes"] == total and usage["marked_bytes"] == len(files["apk"])
    assert usage["next_cleanup_at"] and not preview()["delete_bytes"]
    assert h.client.get(url + "apk/download").status_code == 410
    assert (
        h.client.post(
            f"/api/v1/builds/{old}/reanalyze",
            json={},
            headers={**web, "Idempotency-Key": str(uuid.uuid4())},
        ).status_code
        == 410
    )
    with Session(h.engine) as db:
        marked = db.scalar(select(ArtifactBlob).where(ArtifactBlob.gc_marked_at.is_not(None)))
        path = h.config.blob_root / marked.storage_key
        assert path.is_file()
        marked.gc_marked_at = now() - timedelta(hours=25)
        db.commit()
    plan = preview()
    assert plan["delete_bytes"] == len(files["apk"]) and plan["mark_bytes"] == 0
    assert apply(plan).status_code == 200
    assert not path.exists()
    assert h.client.get(STORAGE).json()["total_bytes"] == total - len(files["apk"])
    for role in ("build_meta", "unity_report"):
        assert h.client.get(url + role + "/download").content == files[role]
    assert h.client.get(f"/api/v1/builds/{old}/unity-assets").json()["items"]
    assert h.client.get(f"/api/v1/builds/{new}/artifacts/apk/download").status_code == 200
    assert result(h, old)["result"] == before["result"]
    assert h.client.get(f"/api/v1/builds/{old}/entries").json()["items"]
    assert h.client.get(comparison + "/changes").json()["items"]
    manual = h.client.post(
        "/api/v1/comparisons",
        json={"base_build_id": old, "target_build_id": new},
        headers={**web, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert manual.status_code == 202
    cid = manual.json()["comparison_id"]
    with Session(h.engine) as db:
        job_id = db.scalar(select(Job.id).where(Job.comparison_id == uuid.UUID(cid)))
    run(h, str(job_id))
    assert h.client.get(f"/api/v1/comparisons/{cid}/changes").json()["items"]
    with Session(h.engine) as db:
        events = db.scalars(select(AuditEvent).where(AuditEvent.action == "retention.apply")).all()
        assert len(events) == 2
        assert all(
            e.actor != "local-ops" and e.request_id and e.project_id == h.project_id for e in events
        )


def test_storage_cleanup_permissions_freshness_and_protections(pipeline: Harness):
    h = pipeline
    old, _ = analyzed(h, "old", 120)
    analyzed(h, "new", 60)
    viewer = admin_login(h, "viewer")
    for route in ("/preview", "/apply/" + str(uuid.uuid4())):
        for headers in (viewer, h.headers):
            assert h.client.post(STORAGE + route, json=OLD_APKS, headers=headers).status_code == 404
    web = admin_login(h)
    url = STORAGE + "/preview"
    assert h.client.post(url, json=OLD_APKS).status_code == 403
    assert (
        h.client.post(
            url.replace("demo-game", "other-game"), json=OLD_APKS, headers=web
        ).status_code
        == 404
    )
    for bad in ({}, {**OLD_APKS, "days": 0}, {**OLD_APKS, "path": "/"}, {**POLICY, "days": 1}):
        assert h.client.post(url, json=bad, headers=web).status_code == 422
    assert h.client.post(url, json={**OLD_APKS, "days": 500}, headers=web).json()["mark_bytes"] == 0
    plan = h.client.post(url, json=OLD_APKS, headers=web).json()
    apply = STORAGE + "/apply/" + plan["plan_id"]
    assert h.client.post(apply, json=OLD_APKS).status_code == 403
    assert h.client.post(apply, json=POLICY, headers=web).status_code == 409
    assert h.client.post(apply, json={**OLD_APKS, "days": 10}, headers=web).status_code == 409
    assert h.client.put(f"/api/v1/builds/{old}/pin", json={"pinned": True}, headers=web).is_success
    assert h.client.post(apply, json=OLD_APKS, headers=web).status_code == 409
    assert h.client.post(url, json=OLD_APKS, headers=web).json()["mark_bytes"] == 0
    with Session(h.engine) as db:
        db.get(Build, uuid.UUID(old)).pinned = False
        db.get(Project, h.project_id).fixed_baseline_id = uuid.UUID(old)
        db.get(AuditEvent, uuid.UUID(plan["plan_id"])).created_at = now() - timedelta(days=2)
        db.commit()
    assert h.client.post(url, json=OLD_APKS, headers=web).json()["mark_bytes"] == 0
    assert (
        h.client.post(apply, json=OLD_APKS, headers=web).json()["error"]["code"]
        == "RETENTION_PLAN_EXPIRED"
    )
    with Session(h.engine) as db:
        db.get(Project, h.project_id).fixed_baseline_id = None
        db.commit()
    assert (
        h.client.post(
            f"/api/v1/builds/{old}/reanalyze",
            json={},
            headers={**web, "Idempotency-Key": str(uuid.uuid4())},
        ).status_code
        == 202
    )
    assert h.client.post(url, json=OLD_APKS, headers=web).json()["mark_bytes"] == 0


def test_retention_web_scope_and_reused_apk_stop_pending_deletion(pipeline: Harness):
    h = pipeline
    old, files = analyzed(h, "original", 120)
    analyzed(h, "latest", 60)
    web = admin_login(h)
    preview = STORAGE + "/preview"
    mark = h.client.post(preview, json=OLD_APKS, headers=web).json()
    assert h.client.post(
        STORAGE + "/apply/" + mark["plan_id"], json=OLD_APKS, headers=web
    ).is_success
    with Session(h.engine) as db:
        blob = db.scalar(select(ArtifactBlob).where(ArtifactBlob.gc_marked_at.is_not(None)))
        blob.gc_marked_at = now() - timedelta(hours=25)
        db.commit()
    remove = h.client.post(preview, json=OLD_APKS, headers=web).json()
    assert remove["delete_blobs"] == 1
    new, _ = analyzed(h, "reused", 5, files["apk"])
    assert (
        h.client.post(
            STORAGE + "/apply/" + remove["plan_id"], json=OLD_APKS, headers=web
        ).status_code
        == 409
    )
    assert h.client.get(f"/api/v1/builds/{old}/artifacts/apk/download").status_code == 410
    assert h.client.get(f"/api/v1/builds/{new}/artifacts/apk/download").content == files["apk"]

    manifest, partial = submission("interrupted")
    bid = init(h, manifest).json()["build_id"]
    assert put(h, bid, "build_meta", partial["build_meta"]).status_code == 201
    age(h, bid)
    with Session(h.engine) as db:
        db.get(Build, uuid.UUID(bid)).upload_expires_at = now() - timedelta(days=1)
        db.commit()
    manual = h.client.post(preview, json=OLD_APKS, headers=web).json()
    assert not manual["expire_uploads"] and not manual["expire_indices"]
    policy = h.client.post(preview, json=POLICY, headers=web).json()
    assert policy["expire_uploads"] == policy["expire_artifacts"] == 1
    assert policy["mark_bytes"] == len(partial["build_meta"])
    assert h.client.post(
        STORAGE + "/apply/" + policy["plan_id"], json=POLICY, headers=web
    ).is_success
    assert result(h, bid)["upload_state"] == "EXPIRED"
    assert h.client.get(f"/api/v1/builds/{new}/artifacts/apk/download").content == files["apk"]

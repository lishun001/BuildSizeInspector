"""按项目配置采集范围。变更列表只展示与当前比较吻合的 Git 证据。"""

import uuid
from typing import Any

from fastapi import APIRouter, Header, Query, Request, Response
from sqlalchemy import select

from buildsize.api.builds import comparison_access
from buildsize.api.dependencies import DB, Auth, mutation
from buildsize.api.rules import check_version
from buildsize.auth.service import project_access
from buildsize.db.models import Build, Membership, Project
from buildsize.domain.errors import BuildSizeError
from buildsize.services import git_evidence as git
from buildsize.services.builds import audit

router = APIRouter(prefix="/api/v1")


@router.get("/settings/git/projects")
def administered(actor: Auth, db: DB) -> dict[str, Any]:
    if not actor.user_id:
        raise BuildSizeError("NOT_FOUND", "资源不存在或无权访问")
    query = (
        select(Project.key, Project.name)
        .join(Membership)
        .where(Membership.user_id == actor.user_id, Membership.role == "admin")
        .order_by(Project.key)
    )
    return {"items": [{"key": key, "name": name} for key, name in db.execute(query)]}


def configuration(db: DB, p: Project, response: Response) -> dict[str, Any]:
    last = db.scalar(
        select(Build.build_metadata)
        .where(
            Build.project_id == p.id,
            Build.upload_state == "SEALED",
            Build.current_analysis_id.is_not(None),
        )
        .order_by(Build.build_completed_at.desc(), Build.id.desc())
        .limit(1)
    )
    response.headers["ETag"] = f'"{p.git_version}"'
    return {
        "version": p.git_version,
        **git.settings(p).model_dump(),
        "detected": (last or {}).get("repositories", []),
    }


@router.get("/projects/{key}/git-settings")
def get_settings(key: str, actor: Auth, db: DB, response: Response) -> dict[str, Any]:
    return configuration(db, project_access(db, actor, key, admin=True), response)


@router.put("/projects/{key}/git-settings")
def set_settings(
    key: str,
    body: git.GitSettings,
    actor: Auth,
    db: DB,
    request: Request,
    response: Response,
    if_match: str | None = Header(None),
) -> dict[str, Any]:
    mutation(request, actor)
    p = project_access(db, actor, key, admin=True)
    db.refresh(p, with_for_update=True)
    check_version(if_match, p.git_version)
    p.git_version += 1
    p.git_settings = body.model_dump()
    audit(db, actor, p.id, "git.settings.update", p.id, request.state.request_id)
    result = configuration(db, p, response)
    db.commit()
    return result


@router.get("/comparisons/{comparison_id}/git")
def comparison_git(
    comparison_id: uuid.UUID,
    actor: Auth,
    db: DB,
    repo_key: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    commit_offset: int = Query(0, ge=0),
) -> dict[str, Any]:
    c = comparison_access(db, actor, comparison_id)
    if c.status not in {"COMPARED", "NO_BASELINE"}:
        raise BuildSizeError("ANALYSIS_NOT_AVAILABLE", "比较尚不可用")
    p = db.get(Project, c.project_id)
    assert p
    mapping = {r.repo_key: r for r in git.settings(p).repositories}
    info = git.summary(db, c)
    rows = git.ranges(db, c, info)
    counts = git.counts(db, rows)

    def snapshots(bid: uuid.UUID | None) -> dict[str, Any]:
        b = db.get(Build, bid) if bid else None
        return (
            {r["repo_key"]: r for r in (b.build_metadata or {}).get("repositories", [])}
            if b
            else {}
        )

    before, after = snapshots(c.base_build_id), snapshots(c.target_build_id)
    matched = {r.repo_key: r for r in rows}
    repos = []
    items: list[dict[str, Any]] = []
    commits: list[dict[str, str]] = []
    skip = offset
    skip_commits = commit_offset
    for key in sorted(before.keys() | after.keys()):
        a, b = before.get(key, {}), after.get(key, {})
        repo = matched.get(key)
        repos.append(
            {
                "repo_key": key,
                "base": a.get("revision"),
                "head": b.get("revision"),
                "dirty": bool(a.get("dirty") or b.get("dirty")),
                "range_status": repo.range_status if repo else "missing",
                "commit_count": len(repo.commit_ids) if repo else None,
                "file_count": counts.get(key),
                "web_url": mapping[key].web_url if key in mapping else "",
            }
        )
        if not repo or (repo_key and repo_key != key):
            continue
        if skip_commits < len(repo.commit_ids) and len(commits) <= limit:
            commits.extend(
                {"repo_key": key, "id": sha}
                for sha in repo.commit_ids[skip_commits : skip_commits + limit + 1 - len(commits)]
            )
        skip_commits = max(0, skip_commits - len(repo.commit_ids))
        if skip < counts[key] and len(items) <= limit:
            for change in git.files(db, repo, skip, limit + 1 - len(items)):
                items.append(
                    {
                        "repo_key": key,
                        "status": change.status,
                        "old_path": change.old_path,
                        "new_path": change.new_path,
                        "source_guid": change.source_guid,
                    }
                )
        skip = max(0, skip - counts[key])
    return {
        "status": info.get("git_evidence_status", "missing"),
        "source": info.get("git_source", "ci" if rows else None),
        "repositories": repos,
        "commit_count": sum(len(r.commit_ids) for r in rows) if rows else None,
        "file_count": sum(counts.values()) if rows else None,
        "items": items[:limit],
        "next_offset": offset + limit if len(items) > limit else None,
        "commits": commits[:limit],
        "next_commit_offset": commit_offset + limit if len(commits) > limit else None,
    }

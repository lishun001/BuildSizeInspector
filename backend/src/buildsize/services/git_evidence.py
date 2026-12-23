"""从精确匹配的修订或单次比较补充证据读取，禁止用其它基线的范围。"""

import re
import uuid
from collections.abc import Iterable
from typing import Any, Self
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from buildsize.db.models import (
    AnalysisRevision,
    AuditEvent,
    Build,
    Comparison,
    GitFileChangeRow,
    GitRangeRow,
    GitSupplement,
    Project,
)
from buildsize.domain.contracts import (
    Contract,
    GitChange,
    GitChanges,
    GitRepository,
    RepoKey,
    unique,
)


class GitMapping(Contract):
    repo_key: RepoKey
    unity_root: str = Field(default="", max_length=512)
    web_url: str = Field(default="", max_length=512)

    @model_validator(mode="after")
    def validate_mapping(self) -> Self:
        if self.unity_root not in {"", "."} and (
            re.search(r"[\\:\x00-\x1f]", self.unity_root)
            or {"", ".", ".."}.intersection(self.unity_root.split("/"))
        ):
            raise ValueError("Unity 根目录须是仓库内的相对路径")
        if self.web_url:
            url = urlsplit(self.web_url)
            if (
                not re.fullmatch(
                    r"https://[A-Za-z0-9.-]+(?::[0-9]+)?/[A-Za-z0-9._~/-]+", self.web_url
                )
                or not url.hostname
                or url.port == 0
                or any(part in {".", ".."} for part in url.path.split("/"))
            ):
                raise ValueError("仓库网页需为不含凭据的 HTTPS 地址")
        return self


class GitSettings(Contract):
    enabled: bool = True
    repositories: list[GitMapping] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def check_keys(self) -> Self:
        unique([r.repo_key for r in self.repositories], "Git 仓库")
        return self


def settings(project: Project) -> GitSettings:
    return GitSettings.model_validate(project.git_settings or {})


def collection(project: Project) -> dict[str, Any]:
    cfg = settings(project)
    return {"enabled": cfg.enabled, "repo_keys": [r.repo_key for r in cfg.repositories]}


def supplement(db: Session, project: Project, comparison_id: uuid.UUID, report: GitChanges) -> bool:
    comparison = db.scalar(
        select(Comparison)
        .where(Comparison.id == comparison_id, Comparison.project_id == project.id)
        .with_for_update()
    )
    if (
        not comparison
        or comparison.status != "COMPARED"
        or not comparison.base_build_id
        or not comparison.base_revision_id
        or not comparison.target_revision_id
        or (comparison.summary or {}).get("git_evidence_status") != "missing"
    ):
        raise ValueError("仅可补充本项目已有基线且缺少 Git 证据的比较")
    old = db.get(GitSupplement, comparison_id)
    payload = report.model_dump(mode="json")
    if old:
        if old.report != payload:
            raise ValueError("已有不同的补充证据，禁止覆盖")
        return False
    base = db.get(Build, comparison.base_build_id)
    target = db.get(Build, comparison.target_build_id)
    if (
        not base
        or not target
        or base.project_id != project.id
        or target.project_id != project.id
        or report.requested_base_build_id != str(base.id)
        or report.run_id != str(target.run_id)
        or not report.repositories
    ):
        raise ValueError("项目、基线或目标构建身份不匹配")
    for rid, bid in [
        (comparison.base_revision_id, base.id),
        (comparison.target_revision_id, target.id),
    ]:
        rev = db.get(AnalysisRevision, rid)
        if not rev or rev.build_id != bid or rev.status not in {"READY", "PARTIAL"}:
            raise ValueError("比较修订不可用")
    before = {r["repo_key"]: r for r in (base.build_metadata or {}).get("repositories", [])}
    after = {r["repo_key"]: r for r in (target.build_metadata or {}).get("repositories", [])}
    matched = []
    partial = False
    count = 0
    for row in report.repositories:
        a, b = before.get(row.repo_key), after.get(row.repo_key)
        if (
            not a
            or not b
            or row.base_revision != a["revision"]
            or row.head_revision != b["revision"]
            or row.range_status != "complete"
            or row.is_ancestor is not True
            or (row.base_revision != row.head_revision and row.head_revision not in row.commit_ids)
            or (row.base_revision == row.head_revision and (row.changes or row.commit_ids))
        ):
            raise ValueError("补充证据与两端仓库提交不匹配或范围不完整")
        partial = partial or a["dirty"] or b["dirty"]
        matched.append(row.repo_key)
        count += len(row.changes)
    summary = {
        "git_evidence_status": "partial"
        if partial or set(matched) != set(before) | set(after)
        else "complete",
        "git_matched_repositories": matched,
        "git_change_count": count,
        "git_source": "supplement",
    }
    db.add(GitSupplement(comparison_id=comparison_id, report=payload, summary=summary))
    db.add(
        AuditEvent(
            project_id=project.id,
            actor="local-admin",
            action="git.supplement",
            object_id=str(comparison_id),
        )
    )
    return True


def summary(db: Session, comparison: Comparison) -> dict[str, Any]:
    result = dict(comparison.summary or {})
    if result.get("git_evidence_status") == "missing":
        extra = db.get(GitSupplement, comparison.id)
        if extra:
            result.update(extra.summary)
    return result


Range = GitRangeRow | GitRepository


def ranges(db: Session, comparison: Comparison, info: dict[str, Any]) -> list[Range]:
    matched = info.get("git_matched_repositories", [])
    if not matched:
        return []
    if info.get("git_source") == "supplement":
        item = db.get(GitSupplement, comparison.id)
        assert item
        return list(GitChanges.model_validate(item.report).repositories)
    return list(
        db.scalars(
            select(GitRangeRow)
            .where(
                GitRangeRow.revision_id == comparison.target_revision_id,
                GitRangeRow.repo_key.in_(matched),
            )
            .order_by(GitRangeRow.repo_key)
        )
    )


def files(
    db: Session, repo: Range, offset: int = 0, limit: int | None = None
) -> Iterable[GitFileChangeRow | GitChange]:
    if isinstance(repo, GitRepository):
        return repo.changes[offset : offset + limit if limit is not None else None]
    query = (
        select(GitFileChangeRow)
        .where(GitFileChangeRow.range_id == repo.id)
        .order_by(GitFileChangeRow.change_index)
        .offset(offset)
        .limit(limit)
        .execution_options(yield_per=500)
    )
    return db.scalars(query)


def counts(db: Session, repos: list[Range]) -> dict[str, int]:
    values = {r.repo_key: len(r.changes) if isinstance(r, GitRepository) else 0 for r in repos}
    ids = {r.id: r.repo_key for r in repos if isinstance(r, GitRangeRow)}
    if ids:
        for rid, count in db.execute(
            select(GitFileChangeRow.range_id, func.count())
            .where(GitFileChangeRow.range_id.in_(ids))
            .group_by(GitFileChangeRow.range_id)
        ):
            values[ids[rid]] = count
    return values

"""已冻结 APK 修订中的 Bundle 索引读取。"""

from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from buildsize.comparison.bundles import BUNDLE_SUFFIXES, YOO_HASH, YOO_PREFIX, BundleFile
from buildsize.db.models import AnalysisRevision, ApkEntryRow


def registered_paths(revision: AnalysisRevision) -> set[str]:
    summary = revision.summary or {}
    return set(summary.get("apk", {}).get("asset_bundle_paths", ())) | {
        report["apk_path"] for report in summary.get("asset_bundles", ())
    }


def bundle_files(
    db: Session, revision: AnalysisRevision, known_paths: set[str]
) -> dict[str, BundleFile]:
    reports: dict[str, dict[str, Any]] = {
        report["apk_path"]: report for report in (revision.summary or {}).get("asset_bundles", ())
    }
    query = select(ApkEntryRow).where(
        ApkEntryRow.revision_id == revision.id, ApkEntryRow.is_directory.is_(False)
    )
    rows = {
        row.normalized_path: row
        for row in db.scalars(
            query.where(
                ApkEntryRow.normalized_path.startswith("assets/", autoescape=True),
                or_(
                    *(func.lower(ApkEntryRow.normalized_path).endswith(s) for s in BUNDLE_SUFFIXES)
                ),
            )
        )
    }
    by_file_header_or_report = sorted(known_paths - rows.keys())
    for start in range(0, len(by_file_header_or_report), 4000):
        for entry in db.scalars(
            query.where(
                ApkEntryRow.normalized_path.in_(by_file_header_or_report[start : start + 4000])
            )
        ):
            rows[entry.normalized_path] = entry

    bundles = {}
    for path, row in rows.items():
        report = reports.get(path)
        basename = path.rsplit("/", 1)[-1]
        yoo = report["source"] == "yooasset" if report else path.startswith(YOO_PREFIX)
        bundles[path] = BundleFile(
            path,
            report["name"] if report else YOO_HASH.sub("", basename) if yoo else basename,
            "yooasset" if yoo else "assetbundle",
            row.content_sha256,
            row.compressed_bytes,
            row.compression_method,
            frozenset(report["asset_paths"]) if report else None,
            report.get("asset_packed_bytes", {}) if report else {},
        )
    return bundles

"""打包机报告上报，只使用 Python 3 标准库与 Git。APK 只读摘要。"""

import argparse
import hashlib
import http.client
import json
import os
import re
import ssl
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import parse_qsl, quote, unquote, urlencode, urlsplit

NAMESPACE = uuid.UUID("c7d4d891-e279-44c6-b16f-8a81abb6ebdc")
JSON_LIMIT = 64 * 1024**2
ROLES = {"unity-report.json": "unity_report", "asset-importers.json": "asset_importers"}
PGYER_BUILD_KEY = re.compile(r"[A-Za-z0-9_-]{1,128}")


class HandoffError(Exception):
    pass


def encode(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def fingerprint(value):
    return hashlib.sha256(encode(value)).hexdigest()


def read_json(path, limit=JSON_LIMIT):
    if path.is_symlink() or not path.is_file():
        raise HandoffError("缺少本次构建所需的普通 JSON 文件")
    with path.open("rb") as source:
        content = source.read(limit + 1)
    if len(content) > limit:
        raise HandoffError("JSON 文件超过大小限制")
    value = json.loads(content)
    if not isinstance(value, dict):
        raise HandoffError("JSON 根节点必须为对象")
    return value


def save_once(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent) as file:
        file.write(encode(value) + b"\n")
        file.flush()
        try:
            os.link(file.name, path)
        except FileExistsError:
            if read_json(path) != value:
                raise HandoffError("已有回执或上下文属于不同构建，未覆盖") from None


def merge(old, new):
    if old is not None and new is not None and old != new:
        raise HandoffError("CI 配置与本次构建实际值冲突")
    return new if new is not None else old


def git(path, *args, deadline=None):
    git_env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR") if key in os.environ}
    timeout = 30 if deadline is None else deadline - time.monotonic()
    if timeout <= 0:
        raise ValueError("本地 Git 差异采集超时")
    with tempfile.TemporaryFile() as output:
        subprocess.run(
            ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", *args],
            cwd=path,
            env={
                **git_env,
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_OPTIONAL_LOCKS": "0",
                "GIT_NO_LAZY_FETCH": "1",
                "GIT_NO_REPLACE_OBJECTS": "1",
            },
            stdout=output,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=timeout,
        )
        if output.tell() > JSON_LIMIT:
            raise HandoffError("Git 输出超过预算")
        output.seek(0)
        return output.read()


def snapshot(spec, workspace):
    path = workspace / spec["path"]
    return {
        "repo_key": spec["repo_key"],
        "kind": spec["kind"],
        "relative_path": os.path.relpath(path.resolve(), workspace),
        "revision": git(path, "rev-parse", "--verify", "HEAD").decode().strip(),
        "dirty": bool(git(path, "status", "--porcelain=v1", "-z", "--untracked-files=normal")),
    }


def prepare(args, directory):
    cfg = read_json(args.config, 1024**2)
    if (
        cfg.get("schema_version") != 1
        or set(cfg) - {"schema_version", "ci", "metadata", "repositories"}
        or not 1 <= len(cfg.get("repositories", [])) <= 200
    ):
        raise HandoffError("CI 配置版本或仓库列表无效")
    if set(cfg["metadata"]) - {
        "channel",
        "branch",
        "application_id",
        "version_name",
        "version_code",
        "build_completed_at",
        "settings",
        "content_policy",
        "toolchain",
        "warnings",
    }:
        raise HandoffError("CI 元数据含未知字段，请使用现有配置模板")
    if set(cfg.get("ci", {})) - {"instance_id", "job_full_name", "build_number", "build_url"}:
        raise HandoffError("CI 身份配置含未知字段")
    if any(set(spec) != {"repo_key", "kind", "path"} for spec in cfg["repositories"]):
        raise HandoffError("仓库配置应包含 repo_key、kind 和 path")
    ci = {
        field: merge(cfg.get("ci", {}).get(field), os.getenv(env) or None)
        for field, env in (
            ("instance_id", "BUILDSIZE_CI_INSTANCE_ID"),
            ("job_full_name", "JOB_NAME"),
            ("build_number", "BUILD_NUMBER"),
            ("build_url", "BUILD_URL"),
        )
    }
    if not all(isinstance(value, str) and value for value in ci.values()):
        raise HandoffError(
            "缺少 Jenkins 构建身份，请检查 JOB_NAME、BUILD_NUMBER、BUILD_URL 和 CI 实例"
        )
    logical = [
        args.project,
        ci["instance_id"],
        ci["job_full_name"],
        ci["build_number"],
        args.variant,
    ]
    run_id = str(uuid.uuid5(NAMESPACE, fingerprint(logical)))
    report_directory = directory / "reports" / run_id
    branch = os.getenv("BRANCH_NAME") or None
    if branch is None and cfg["metadata"].get("branch") is None:
        branch = os.getenv("GIT_BRANCH") or None
    context = {
        "project_key": args.project,
        "variant": args.variant,
        "ci": ci,
        "run_id": run_id,
        "workspace": str(args.workspace.resolve()),
        "config": cfg,
        "report_directory": str(report_directory),
        "branch": branch,
    }
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / "context.json"
    if path.exists():
        previous = read_json(path, 1024**2)
        if any(previous.get(key) != value for key, value in context.items()):
            raise HandoffError("已有上下文与本次构建不一致")
    else:
        workspace = Path(context["workspace"])
        context["repositories"] = [snapshot(spec, workspace) for spec in cfg["repositories"]]
        save_once(path, context)
    return {"run_id": run_id, "report_directory": str(report_directory)}


def file_digest(path, limit):
    if path.is_symlink() or not path.is_file():
        raise HandoffError("产物必须为普通文件")
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        before = os.fstat(source.fileno())
        while chunk := source.read(1024**2):
            size += len(chunk)
            if size > limit:
                raise HandoffError("产物超过大小限制")
            digest.update(chunk)
        after = os.fstat(source.fileno())
    if size != before.st_size or (before.st_mtime_ns, before.st_ctime_ns) != (
        after.st_mtime_ns,
        after.st_ctime_ns,
    ):
        raise HandoffError("计算摘要期间产物发生变化")
    return {"bytes": size, "sha256": digest.hexdigest()}


def capture(context):
    root = Path(context["report_directory"])
    receipt = read_json(root / "capture-complete.json", 1024**2)
    run_id = context["run_id"]
    if receipt.get("schema_version") != 1 or receipt.get("run_id") != run_id:
        raise HandoffError("Unity 采集回执与本次构建不匹配")
    allowed = {*ROLES, "unity-settings.json"}
    files = {}
    artifacts = receipt.get("artifacts")
    if not isinstance(artifacts, list) or not 2 <= len(artifacts) <= len(allowed):
        raise HandoffError("Unity 采集回执文件列表无效")
    for item in artifacts:
        name = item["filename"]
        if name not in allowed or name in files:
            raise HandoffError("采集回执包含未知或重复文件")
        path = root / name
        if file_digest(path, JSON_LIMIT) != {key: item[key] for key in ("bytes", "sha256")}:
            raise HandoffError("Unity 报告大小或 SHA-256 与采集回执不符")
        files[name] = path, item
    if not {"unity-report.json", "unity-settings.json"} <= files.keys():
        raise HandoffError("采集回执缺少本次 Unity 构建报告或设置快照")
    report = read_json(files["unity-report.json"][0])
    settings = read_json(files["unity-settings.json"][0])
    if (
        report.get("run_id") != run_id
        or settings.get("run_id") != run_id
        or settings.get("platform") != "Android"
        or report.get("build_result") in {"Failed", "Cancelled"}
    ):
        raise HandoffError("Unity 报告构建身份、平台或结果无效")
    if report.get("unity_version") != settings["settings"]["unity_version"]:
        raise HandoffError("Unity 报告版本与实际设置快照不一致")
    if "asset-importers.json" in files:
        importers = read_json(files["asset-importers.json"][0])
        if (
            importers.get("run_id") != run_id
            or importers.get("unity_version") != report["unity_version"]
        ):
            raise HandoffError("Importer 快照与本次 Unity 构建不一致")
    return settings, files


def build_meta(context, unity, completed_at):
    cfg = context["config"]["metadata"]
    workspace = Path(context["workspace"])
    repos = []
    specs = context["config"]["repositories"]
    if len(specs) != len(context["repositories"]):
        raise HandoffError("CI 仓库快照不完整")
    for index, spec in enumerate(specs):
        before = context["repositories"][index]
        actual = snapshot(spec, workspace)
        if actual["revision"] != before["revision"]:
            raise HandoffError("源码 HEAD 在 Unity 构建前后发生变化")
        repos.append({**before, "dirty": before["dirty"] or actual["dirty"]})

    def settings_group(name):
        configured = cfg.get(name, {})
        actual = unity[name]
        return {
            key: merge(configured.get(key), actual.get(key))
            for key in configured.keys() | actual.keys()
        }

    return {
        "schema_version": 1,
        "platform": "Android",
        "artifact_type": "APK",
        **{key: context[key] for key in ("run_id", "project_key", "variant", "ci")},
        **{
            key: merge(cfg.get(key), unity.get(key))
            for key in ("application_id", "version_name", "version_code")
        },
        "channel": cfg["channel"],
        "branch": merge(cfg.get("branch"), context["branch"]),
        "build_completed_at": merge(cfg.get("build_completed_at"), completed_at),
        "settings": settings_group("settings"),
        "content_policy": settings_group("content_policy"),
        "repositories": repos,
        "toolchain": {
            **{
                key: cfg.get("toolchain", {}).get(key)
                for key in (
                    "java_version",
                    "gradle_version",
                    "agp_version",
                    "ndk_version",
                    "android_build_tools_version",
                )
            },
            "exporter_version": merge(
                cfg.get("toolchain", {}).get("exporter_version"), unity["exporter_version"]
            ),
        },
        "warnings": [*cfg.get("warnings", []), *unity.get("warnings", [])],
    }


class UploadApi:
    def __init__(self):
        self.url = os.environ.get("BUILDSIZE_API_URL", "").rstrip("/")
        self.address = urlsplit(self.url)
        self.token = os.environ.get("BUILDSIZE_API_TOKEN", "")
        if (
            not self.address.hostname
            or self.address.username is not None
            or self.address.query
            or self.address.fragment
            or not re.fullmatch(r"[A-Za-z0-9_-]+", self.token)
            or (
                self.address.scheme != "https"
                and not (
                    self.address.scheme == "http"
                    and self.address.hostname in {"localhost", "127.0.0.1", "::1"}
                )
            )
        ):
            raise HandoffError("需要 BuildSize HTTPS 地址和项目令牌，HTTP 只允许本机验证")
        prefix = self.address.path
        self.prefix = prefix if prefix.endswith("/api/v1") else prefix + "/api/v1"
        self.ssl_context = None
        ca_file = os.environ.get("SSL_CERT_FILE")
        if self.address.scheme == "https" and ca_file:
            try:
                self.ssl_context = ssl.create_default_context(cafile=ca_file)
            except OSError as error:
                raise HandoffError("BuildSize 无法加载 SSL_CERT_FILE 指定的 HTTPS 证书") from error

    def request(self, method, path, body, headers):
        timeout = 5 if method == "GET" else 120
        if self.address.scheme == "https":
            conn = http.client.HTTPSConnection(
                self.address.hostname, self.address.port, timeout=timeout, context=self.ssl_context
            )
        else:
            conn = http.client.HTTPConnection(
                self.address.hostname, self.address.port, timeout=timeout
            )
        try:
            conn.request(
                method,
                self.prefix + path,
                body,
                {"Authorization": "Bearer " + self.token, **headers},
            )
            with conn.getresponse() as response:
                payload = response.read(4 * 1024**2 + 1)
                if response.status not in {200, 201, 202} or len(payload) > 4 * 1024**2:
                    raise HandoffError(f"BuildSize 请求未完成，HTTP {response.status}")
                return json.loads(payload) if payload else None
        finally:
            conn.close()


def pgyer_url(publish_log, output):
    if publish_log.is_symlink() or not publish_log.is_file():
        raise HandoffError("缺少本次蒲公英发布日志")
    with publish_log.open("rb") as file:
        log = file.read(1024**2 + 1)
    _, marker, payload = log.rpartition(b"Full response JSON:")
    if len(log) > 1024**2 or not marker:
        raise HandoffError("蒲公英发布日志缺少本次发布结果")
    try:
        result = json.loads(payload)
        build_key = result["data"]["buildKey"]
        if result["code"] != 0 or not PGYER_BUILD_KEY.fullmatch(build_key):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise HandoffError("蒲公英发布结果缺少有效 buildKey") from None

    api_key = os.environ.get("PGY_API_KEY") or os.environ.get("PGYER_KEY")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", api_key or ""):
        raise HandoffError("缺少本次发布的蒲公英 API Key")
    connection = http.client.HTTPSConnection("www.pgyer.com", timeout=20)
    try:
        query = urlencode({"_api_key": api_key, "buildKey": build_key})
        connection.request(
            "GET", f"/apiv2/app/install?{query}", headers={"User-Agent": "BuildSizeInspector/0.1"}
        )
        with connection.getresponse() as response:
            url = response.getheader("Location")
            if response.status not in {301, 302, 303, 307, 308} or not url:
                try:
                    code = json.loads(response.read(4096))["code"]
                except (ValueError, KeyError, TypeError):
                    code = None
                status = f"HTTP {response.status}"
                if type(code) is int and 0 <= code <= 99999:
                    status += f"，业务码 {code}"
                raise HandoffError(f"蒲公英未返回 APK 文件跳转（{status}）")
    except (OSError, http.client.HTTPException):
        raise HandoffError("蒲公英 HTTPS 请求失败") from None
    finally:
        connection.close()

    if (
        len(url) > 8192
        or not re.fullmatch(r"[!-~]+", url)
        or any(character in url for character in ("\\", "#"))
    ):
        raise HandoffError("蒲公英返回的跳转地址不是可上报的 HTTPS APK 直链（地址字符或长度无效）")
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
    except ValueError:
        raise HandoffError(
            "蒲公英返回的跳转地址不是可上报的 HTTPS APK 直链（地址格式无效）"
        ) from None
    safe_host = host if re.fullmatch(r"[a-z0-9.-]{1,253}", host) and api_key not in host else "未知"
    checks = (
        (parsed.scheme == "https", "缺少 HTTPS 协议"),
        (
            host.endswith(".pgyer.com") or host == "pgyer-apps-cfw.appmeme.com",
            f"主机 {safe_host} 不在已知的蒲公英文件域名中",
        ),
        (parsed.netloc.lower() in {host, f"{host}:443"}, "主机含用户信息或端口不受支持"),
        (parsed.path.lower().endswith(".apk"), "目标路径缺少 APK 后缀"),
        (
            api_key not in unquote(url)
            and not any(
                name.lower() in {"_api_key", "buildpassword"} for name, _ in parse_qsl(parsed.query)
            ),
            "地址含账户凭据",
        ),
    )
    for valid, reason in checks:
        if not valid:
            raise HandoffError(f"蒲公英返回的跳转地址不是可上报的 HTTPS APK 直链（{reason}）")

    with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as staged:
        staged_path = Path(staged.name)
        try:
            staged.write(url.encode("ascii") + b"\n")
            staged.close()
            staged_path.replace(output)
        finally:
            staged_path.unlink(missing_ok=True)
    return build_key


def git_changes(api, context, meta):
    """仅查询当前兼容组，使用本地 Git 提交范围和文件名，按原回执冻结。"""
    query = {
        "application_id": meta["application_id"],
        "channel": meta["channel"],
        "variant": meta["variant"],
        "branch": meta["branch"],
        "build_completed_at": meta["build_completed_at"],
        "ci_instance_id": meta["ci"]["instance_id"],
        "ci_job_full_name": meta["ci"]["job_full_name"],
        "architectures": meta["settings"]["architectures"],
        "development_build": meta["settings"]["development_build"],
        "scripting_backend": meta["settings"]["scripting_backend"],
    }
    if any(value is None for value in query.values()):
        return None
    key = quote(meta["project_key"], safe="")
    candidate = api.request(
        "GET", f"/projects/{key}/baseline-candidate?" + urlencode(query, doseq=True), None, {}
    )
    policy = candidate.get("git_collection", {})
    if not policy.get("enabled", True) or candidate["status"] != "CANDIDATE":
        return None
    selected = set(policy.get("repo_keys", []))
    base = {row["repo_key"]: row["revision"] for row in candidate["repositories"]}
    deadline = time.monotonic() + 30
    remaining = JSON_LIMIT - 2 * 1024**2
    ranges = []
    for repo in meta["repositories"]:
        if selected and repo["repo_key"] not in selected:
            continue
        start = base.get(repo["repo_key"])
        end = repo["revision"]
        row = {
            "repo_key": repo["repo_key"],
            "base_revision": start,
            "head_revision": end,
            "range_status": "missing_base",
            "is_ancestor": None,
            "commit_ids": [],
            "changes": [],
        }
        ranges.append(row)
        if not start or not all(
            re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", rev) for rev in (start, end)
        ):
            continue
        path = Path(context["workspace"]) / repo["relative_path"]
        try:
            git(path, "cat-file", "-e", start + "^{commit}", deadline=deadline)
            row["range_status"] = "failed"
            ancestor = True
            try:
                git(path, "merge-base", "--is-ancestor", start, end, deadline=deadline)
            except subprocess.CalledProcessError as error:
                if error.returncode != 1:
                    raise
                ancestor = False
            commits = (
                git(
                    path,
                    "log",
                    "--format=%H",
                    "--max-count=10001",
                    f"{start}..{end}",
                    "--",
                    deadline=deadline,
                )
                .decode()
                .splitlines()
            )
            if len(commits) > 10000:
                continue
            raw = git(
                path,
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--name-status",
                "-z",
                "-M",
                start,
                end,
                "--",
                deadline=deadline,
            )
            if len(raw) > 8 * 1024**2:
                continue
            fields = iter(raw.split(b"\0"))
            changes = []
            for token in fields:
                if not token:
                    break
                status = token[:1].decode("ascii")
                old = next(fields).decode()
                new = next(fields).decode() if status in {"R", "C"} else old
                if len(changes) >= 100000:
                    raise ValueError("Git 变更超过预算")
                changes.append(
                    {
                        "status": status,
                        "old_path": None if status == "A" else old,
                        "new_path": None if status == "D" else new,
                        "source_guid": None,
                        "old_blob": None,
                        "new_blob": None,
                    }
                )
            row.update(
                range_status="complete" if ancestor else "unrelated_history",
                is_ancestor=ancestor,
                commit_ids=commits,
                changes=changes,
            )
            remaining -= len(encode(row))
            if remaining < 0:
                raise HandoffError("Git 差异超过本次报告预算")
        except (OSError, ValueError, StopIteration, subprocess.SubprocessError):
            continue
    return {
        "schema_version": 1,
        "run_id": context["run_id"],
        "requested_base_build_id": candidate["base_build_id"],
        "repositories": ranges,
        "warnings": [],
    }


def submit(args, directory):
    context = read_json(directory / "context.json", 1024**2)
    download_url = None
    if args.apk_url_file is not None:
        if args.apk_url_file.is_symlink() or not args.apk_url_file.is_file():
            raise HandoffError("缺少本次发布的 APK 下载链接文件")
        with args.apk_url_file.open() as file:
            raw_url = file.read(8194)
        download_url = raw_url.strip()
        if not download_url or len(download_url) > 8192 or len(raw_url) > 8193:
            raise HandoffError("APK 下载链接文件无效")
    if (args.pgyer_build_key is not None or download_url is None) and not PGYER_BUILD_KEY.fullmatch(
        args.pgyer_build_key or ""
    ):
        raise HandoffError("请提供本次发布确认后的蒲公英 buildKey")
    unity, captured = capture(context)
    with args.completed_at_file.open() as file:
        time_text = file.read(129)
    completed_at = time_text.strip()
    if not completed_at or len(time_text) > 128:
        raise HandoffError("最终 APK 完成时间文件无效")
    uploads = {}
    for name, role in ROLES.items():
        if name in captured:
            path, info = captured[name]
            uploads[role] = name, info["bytes"], info["sha256"], path
    artifacts = [{"role": "apk", "filename": "game.apk", **file_digest(args.apk, 2 * 1024**3)}]
    for role, (name, size, sha, _) in uploads.items():
        artifacts.append({"role": role, "filename": name, "bytes": size, "sha256": sha})
    handoff = directory / "handoff.json"
    identity = {
        "context_sha256": fingerprint(context),
        "completed_at": completed_at,
        "pgyer_build_key": args.pgyer_build_key,
        "artifacts": artifacts,
    }
    api = UploadApi()
    if handoff.exists():
        frozen = read_json(handoff)
        if frozen["identity"] != identity:
            raise HandoffError("重试时发现报告、APK 或发布身份变化")
    else:
        frozen = {"identity": identity, "build_meta": build_meta(context, unity, completed_at)}
        try:
            changes = git_changes(api, context, frozen["build_meta"])
            if changes and len(encode(changes)) < JSON_LIMIT - 2 * 1024**2:
                frozen["git_changes"] = changes
        except (HandoffError, ValueError, OSError, http.client.HTTPException, KeyError, TypeError):
            print("BuildSize warning: Git 差异不可用，继续提交构建报告", file=sys.stderr)
        save_once(handoff, frozen)
    if "git_changes" in frozen:
        raw = encode(frozen["git_changes"])
        digest = hashlib.sha256(raw).hexdigest()
        uploads["git_changes"] = "git-changes.json", len(raw), digest, raw
        artifacts.append(
            {
                "role": "git_changes",
                "filename": "git-changes.json",
                "bytes": len(raw),
                "sha256": digest,
            }
        )
    meta = encode(frozen["build_meta"])
    meta_sha = hashlib.sha256(meta).hexdigest()
    artifacts.append(
        {
            "role": "build_meta",
            "filename": "build-meta.json",
            "bytes": len(meta),
            "sha256": meta_sha,
        }
    )
    uploads["build_meta"] = "build-meta.json", len(meta), meta_sha, meta
    manifest = {
        "schema_version": 1,
        **{key: context[key] for key in ("run_id", "project_key", "variant", "ci")},
        "artifacts": sorted(artifacts, key=lambda item: item["role"]),
    }
    receipt = {
        "schema_version": 1,
        "api_url": api.url,
        "run_id": manifest["run_id"],
        "project_key": manifest["project_key"],
        "manifest_sha256": fingerprint(manifest),
        "pgyer_build_key": args.pgyer_build_key,
        "manifest": manifest,
    }
    existing = read_json(args.receipt, 1024**2) if args.receipt.exists() else None
    if existing is not None and any(existing.get(key) != value for key, value in receipt.items()):
        raise HandoffError("已有回执属于不同构建，未提交")
    initialized = api.request(
        "POST",
        f"/projects/{quote(manifest['project_key'], safe='')}/builds",
        encode(manifest),
        {"Content-Type": "application/json", "Idempotency-Key": manifest["run_id"]},
    )
    build_id = str(uuid.UUID(initialized["build_id"]))
    if initialized["run_id"] != manifest["run_id"] or (
        existing is not None and existing["build_id"] != build_id
    ):
        raise HandoffError("服务端构建身份与回执不一致")
    states = {item["role"]: item for item in initialized["artifacts"]}
    for item in artifacts:
        role = item["role"]
        state = states[role]
        if any(state[key] != item[key] for key in ("bytes", "sha256")):
            raise HandoffError("服务端产物摘要与本地清单不一致")
        if role == "apk" or state["state"] == "verified":
            continue
        body = uploads[role][3]
        headers = {
            "Content-Type": "application/octet-stream",
            "Content-Length": str(item["bytes"]),
            "X-Content-SHA256": item["sha256"],
        }
        path = f"/builds/{build_id}/artifacts/{role}"
        if isinstance(body, Path):
            with body.open("rb") as source:
                api.request("PUT", path, source, headers)
        else:
            api.request("PUT", path, body, headers)
    receipt.update(build_id=build_id, report_url=initialized.get("report_url"))
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    save_once(args.receipt, receipt)
    status = initialized
    if download_url:
        status = api.request(
            "POST",
            f"/builds/{build_id}/finalize-from-url",
            encode({"download_url": download_url}),
            {"Content-Type": "application/json"},
        )
    return {
        **receipt,
        "upload_state": status["upload_state"],
        "analysis_state": status["analysis_state"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    before = commands.add_parser("prepare")
    before.add_argument("--directory", type=Path, required=True)
    before.add_argument("--project", required=True)
    before.add_argument("--variant", required=True)
    before.add_argument("--config", type=Path, required=True)
    before.add_argument("--workspace", type=Path, default=Path.cwd())
    link = commands.add_parser("pgyer-url", help="从本次发布结果取得 APK 文件直链")
    link.add_argument("--publish-log", type=Path, required=True)
    link.add_argument("--output", type=Path, required=True)
    after = commands.add_parser("submit")
    after.add_argument("--directory", type=Path, required=True)
    after.add_argument("--apk", type=Path, required=True)
    after.add_argument("--pgyer-build-key")
    after.add_argument("--apk-url-file", type=Path, help="本次 APK 的 HTTPS 直链文件")
    after.add_argument("--completed-at-file", type=Path, required=True)
    after.add_argument("--receipt", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == "pgyer-url":
            print(pgyer_url(args.publish_log, args.output))
        else:
            action = prepare if args.command == "prepare" else submit
            print(encode(action(args, args.directory.resolve())).decode())
        return 0
    except HandoffError as error:
        print(str(error), file=sys.stderr)
    except KeyboardInterrupt:
        return 130
    except ssl.SSLCertVerificationError as error:
        print(f"BuildSize HTTPS 证书校验失败：{error.verify_message}", file=sys.stderr)
    except ssl.SSLError:
        print("BuildSize HTTPS 连接失败", file=sys.stderr)
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        http.client.HTTPException,
        subprocess.SubprocessError,
    ):
        print("报告上报失败，请检查配置、文件、Git 与 BuildSize 网络", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())

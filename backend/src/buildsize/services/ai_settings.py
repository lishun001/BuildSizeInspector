"""启用前沿用部署配置。保存后各进程按需读取同一条记录。"""

import base64
import hmac
import re
from dataclasses import replace
from typing import Any
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from pydantic import Field
from sqlalchemy.orm import Session

from buildsize.config import Config
from buildsize.db.models import AISettings
from buildsize.domain.contracts import Contract
from buildsize.domain.errors import BuildSizeError
from buildsize.services.ai_model import public_address


class Draft(Contract):
    base_url: str = Field(min_length=1, max_length=512)
    model: str = Field(max_length=200)
    api_key: str = Field(default="", max_length=2048, repr=False, exclude=True)
    enabled: bool
    automatic: bool


def normalize_url(value: str) -> str:
    # 只接收基础路径，由服务器统一拼接请求路径。限制域名、端口和路径字符。
    match = re.fullmatch(
        r"https://((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})"
        r"(?::443)?((?:/[a-z0-9._~-]+)*)/?",
        value.strip(),
        re.I | re.ASCII,
    )
    if match:
        host, path = match.groups()
        if (
            len(host) <= 253
            and not path.lower().endswith("/chat/completions")
            and not {".", ".."}.intersection(path.split("/"))
        ):
            return "https://" + host.lower() + path
    raise BuildSizeError(
        "AI_ADDRESS", "请输入公网 HTTPS Base URL，不含凭据、查询参数或 /chat/completions"
    )


def cipher(config: Config, url: str) -> Fernet:
    domain = b"buildsize-ai-settings-v1:" + url.encode()
    return Fernet(
        base64.urlsafe_b64encode(hmac.digest(config.session_secret.encode(), domain, "sha256"))
    )


def stored_key(row: AISettings, config: Config) -> str:
    if not row.version:
        return config.ai_api_key
    if not row.key_ciphertext:
        return ""
    try:
        return cipher(config, row.base_url).decrypt(row.key_ciphertext.encode()).decode()
    except InvalidToken:
        raise BuildSizeError("AI_KEY_INVALID", "无法读取旧密钥，请重新填写 API Key") from None


def current(db: Session, config: Config) -> Config:
    row = db.get(AISettings, 1)
    assert row
    if not row.version:
        return config
    return replace(
        config,
        ai_base_url=row.base_url,
        ai_model=row.model,
        ai_api_key=stored_key(row, config) if row.enabled else "",
        ai_automatic=row.automatic,
        ai_settings_version=row.version,
    )


def view(row: AISettings, config: Config) -> dict[str, Any]:
    return {
        "version": row.version,
        "enabled": row.enabled if row.version else config.ai_enabled,
        "automatic": row.automatic if row.version else config.ai_automatic,
        "model": row.model if row.version else config.ai_model,
        "base_url": row.base_url if row.version else config.ai_base_url,
        "key_configured": bool(row.key_ciphertext if row.version else config.ai_api_key),
    }


def candidate(row: AISettings, config: Config, draft: Draft, *, testing: bool) -> Config:
    url = normalize_url(draft.base_url)
    model = draft.model.strip()
    key = draft.api_key.strip()
    if (model and not re.fullmatch(r"[!-~]+", model)) or (key and not re.fullmatch(r"[!-~]+", key)):
        raise BuildSizeError("INVALID_REQUEST", "请检查模型名称和密钥，去掉空格和换行")
    previous = row.base_url if row.version else config.ai_base_url
    if url != previous:
        if not key:
            raise BuildSizeError("AI_KEY_REQUIRED", "更换 Base URL 后，请重新输入对应的 API Key")
        if not testing:
            host = urlsplit(url).hostname
            assert host
            public_address(host)
    key = key or stored_key(row, config)
    if (draft.enabled or testing) and not (key and model):
        raise BuildSizeError("AI_KEY_REQUIRED", "请填写模型名称和 API Key")
    return replace(
        config, ai_base_url=url, ai_model=model, ai_api_key=key, ai_automatic=draft.automatic
    )

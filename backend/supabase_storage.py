import os
from urllib.parse import quote
import requests
from fastapi import HTTPException
from dotenv import load_dotenv

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
SUPABASE_API_KEY = (
    os.getenv("SUPABASE_SECRET_KEY", "").strip()
    or os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
)
SUPABASE_FIRMWARE_BUCKET = os.getenv("SUPABASE_FIRMWARE_BUCKET", "firmware").strip()
SUPABASE_SIGNED_URL_TTL = int(os.getenv("SUPABASE_SIGNED_URL_TTL", "600"))
STORAGE_TIMEOUT_SEC = 30


def is_storage_configured() -> bool:
    return bool(SUPABASE_URL and SUPABASE_API_KEY and SUPABASE_FIRMWARE_BUCKET)


def _require_storage_config():
    if not is_storage_configured():
        raise HTTPException(
            status_code=503,
            detail="Supabase Storage is not configured (missing SUPABASE_URL or SUPABASE_SECRET_KEY)",
        )


def _auth_headers(content_type: str = None) -> dict:
    headers = {"apikey": SUPABASE_API_KEY}
    # คีย์รุ่นใหม่ (sb_secret_...) ไม่ใช่ JWT ให้ส่งผ่าน apikey อย่างเดียว
    # ส่วนคีย์ Legacy service_role (eyJ...) ส่งควบคู่ใน Authorization: Bearer
    if not SUPABASE_API_KEY.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {SUPABASE_API_KEY}"
    if content_type:
        headers["Content-Type"] = content_type
    return headers


def upload_firmware_bytes(storage_path: str, file_bytes: bytes) -> None:
    _require_storage_config()
    encoded_path = quote(storage_path.lstrip("/"), safe="/")
    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_FIRMWARE_BUCKET}/{encoded_path}"
    headers = _auth_headers("application/octet-stream")
    headers["x-upsert"] = "false"

    try:
        res = requests.post(url, headers=headers, data=file_bytes, timeout=STORAGE_TIMEOUT_SEC)
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Failed to reach Supabase Storage: {exc}") from exc

    if res.status_code not in (200, 201):
        detail = res.text[:200] if res.text else f"HTTP {res.status_code}"
        raise HTTPException(status_code=502, detail=f"Supabase Storage upload failed: {detail}")


def create_signed_download_url(storage_path: str, expires_in: int = None) -> str:
    _require_storage_config()
    ttl = expires_in if expires_in and expires_in > 0 else SUPABASE_SIGNED_URL_TTL
    encoded_path = quote(storage_path.lstrip("/"), safe="/")
    url = f"{SUPABASE_URL}/storage/v1/object/sign/{SUPABASE_FIRMWARE_BUCKET}/{encoded_path}"

    try:
        res = requests.post(
            url,
            headers=_auth_headers("application/json"),
            json={"expiresIn": ttl},
            timeout=STORAGE_TIMEOUT_SEC,
        )
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Failed to request Signed URL: {exc}") from exc

    if res.status_code != 200:
        detail = res.text[:200] if res.text else f"HTTP {res.status_code}"
        raise HTTPException(status_code=502, detail=f"Supabase Signed URL error: {detail}")

    data = res.json()
    signed_path = data.get("signedURL") or data.get("signedUrl") or ""
    if not signed_path:
        raise HTTPException(status_code=502, detail="Supabase did not return a signedURL")

    if signed_path.startswith("http://") or signed_path.startswith("https://"):
        return signed_path
    if signed_path.startswith("/storage/v1/"):
        return f"{SUPABASE_URL}{signed_path}"
    if not signed_path.startswith("/"):
        signed_path = "/" + signed_path
    return f"{SUPABASE_URL}/storage/v1{signed_path}"


def delete_firmware_object(storage_path: str) -> None:
    if not is_storage_configured():
        return
    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_FIRMWARE_BUCKET}"
    try:
        requests.delete(
            url,
            headers=_auth_headers("application/json"),
            json={"prefixes": [storage_path.lstrip("/")]},
            timeout=STORAGE_TIMEOUT_SEC,
        )
    except requests.RequestException:
        pass
    
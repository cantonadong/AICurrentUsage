"""Chrome native-messaging host: reports the Antigravity (agy) quota of the
Google account agy is signed in with (e.g. a Workspace account, whose usage
gemini.google.com does not expose).

It reads agy's own OAuth token from Windows Credential Manager
("gemini:antigravity") and asks the same Cloud Code endpoint agy uses.
The token never leaves this machine except to googleapis.com.

Protocol: the extension sends any JSON message; the host replies once with
  {"ok": true, "email", "tier", "percentUsed", "resetTime", "models": [...]}
or {"ok": false, "error": "<code>", "detail": "..."} and exits.
Run with --test to print the reply to the console instead.
"""
import ctypes
import ctypes.wintypes as w
import datetime
import json
import os
import re
import struct
import sys
import urllib.error
import urllib.parse
import urllib.request

HOST = "https://daily-cloudcode-pa.googleapis.com/v1internal:"
# shortcut: fixed agy client version; bump it if Google starts rejecting old clients.
USER_AGENT = "antigravity/1.5.30 windows/amd64"
CRED_TARGET = "gemini:antigravity"
# agy's own (public, installed-app) OAuth client. Its secret is read from
# agy.exe at runtime instead of being copied into this repo.
AGY_CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com"
AGY_EXE = os.path.join(os.environ.get("LOCALAPPDATA", ""), "agy", "bin", "agy.exe")
SECRET_CACHE = os.path.join(os.environ.get("LOCALAPPDATA", ""), "AICurrentUsage", "agy_client_secret.txt")
TOKEN_URL = "https://oauth2.googleapis.com/token"


class CRED(ctypes.Structure):
    _fields_ = [("Flags", w.DWORD), ("Type", w.DWORD), ("TargetName", w.LPWSTR),
                ("Comment", w.LPWSTR), ("LastWritten", w.FILETIME),
                ("CredentialBlobSize", w.DWORD),
                ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
                ("Persist", w.DWORD), ("AttributeCount", w.DWORD),
                ("Attributes", ctypes.c_void_p), ("TargetAlias", w.LPWSTR),
                ("UserName", w.LPWSTR)]


class HostError(Exception):
    def __init__(self, code, detail=""):
        super().__init__(code)
        self.code, self.detail = code, detail


def read_agy_credential():
    p = ctypes.POINTER(CRED)()
    if not ctypes.windll.advapi32.CredReadW(CRED_TARGET, 1, 0, ctypes.byref(p)):
        raise HostError("agyNotLoggedIn")
    try:
        c = p.contents
        return json.loads(bytes(c.CredentialBlob[:c.CredentialBlobSize]).decode("utf-8"))
    finally:
        ctypes.windll.advapi32.CredFree(p)


def token_expired(tok):
    try:
        expiry = datetime.datetime.fromisoformat(tok["expiry"])
    except (KeyError, TypeError, ValueError):
        return True
    return expiry - datetime.datetime.now(expiry.tzinfo) < datetime.timedelta(minutes=2)


def try_refresh(refresh_token, secret):
    body = urllib.parse.urlencode({"client_id": AGY_CLIENT_ID, "client_secret": secret,
                                   "refresh_token": refresh_token,
                                   "grant_type": "refresh_token"}).encode()
    try:
        with urllib.request.urlopen(TOKEN_URL, body, timeout=20) as r:
            return json.loads(r.read())["access_token"]
    except urllib.error.HTTPError as e:
        err = json.loads(e.read() or b"{}").get("error")
        if err == "invalid_grant":  # refresh token revoked: agy must sign in again
            raise HostError("agyNotLoggedIn", "invalid_grant")
        return None


def refresh_access_token(refresh_token):
    """Gets a fresh access token in memory; agy's stored credential is left untouched."""
    try:
        with open(SECRET_CACHE, encoding="utf-8") as f:
            cached = f.read().strip()
    except OSError:
        cached = None
    if cached:
        token = try_refresh(refresh_token, cached)
        if token:
            return token
    try:
        with open(AGY_EXE, "rb") as f:
            candidates = sorted(set(re.findall(rb"GOCSPX-[A-Za-z0-9_-]{28}", f.read())))
    except OSError as e:
        raise HostError("agyTokenExpired", f"cannot read {AGY_EXE}: {e}")
    for c in candidates:
        secret = c.decode()
        if secret == cached:
            continue
        token = try_refresh(refresh_token, secret)
        if token:
            os.makedirs(os.path.dirname(SECRET_CACHE), exist_ok=True)
            with open(SECRET_CACHE, "w", encoding="utf-8") as f:
                f.write(secret)
            return token
    raise HostError("agyTokenExpired", "no working client secret found in agy.exe")


def call(token, method, body):
    req = urllib.request.Request(
        HOST + method, data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
                 "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:500]
        if e.code == 401:
            raise HostError("agyTokenExpired", detail)
        raise HostError("agyHttpError", f"HTTP {e.code}: {detail}")
    except urllib.error.URLError as e:
        raise HostError("agyHttpError", str(e.reason))


def summarize(models):
    """Quota is shared by the agent models; the scarcest one is what blocks agy."""
    rows = []
    for key, m in models.items():
        q = m.get("quotaInfo")
        if q is None or not m.get("displayName"):
            continue
        # proto3 omits zero values: no remainingFraction means 0 left.
        rows.append({"id": key, "name": m["displayName"],
                     "remaining": float(q.get("remainingFraction", 0)),
                     "resetTime": q.get("resetTime"),
                     "recommended": bool(m.get("recommended"))})
    main = [r for r in rows if r["recommended"]] or rows
    if not main:
        return None, None, rows
    worst = min(main, key=lambda r: r["remaining"])
    return round((1 - worst["remaining"]) * 100), worst["resetTime"], rows


def get_quota():
    cred = read_agy_credential()
    tok = cred.get("token") or {}
    if not tok.get("access_token") and not tok.get("refresh_token"):
        raise HostError("agyNotLoggedIn")
    token = tok.get("access_token")
    if (not token or token_expired(tok)) and tok.get("refresh_token"):
        token = refresh_access_token(tok["refresh_token"])
    metadata = {"metadata": {"ideType": "ANTIGRAVITY", "platform": "PLATFORM_UNSPECIFIED",
                             "pluginType": "GEMINI"}}
    try:
        info = call(token, "loadCodeAssist", metadata)
    except HostError as e:
        if e.code != "agyTokenExpired" or not tok.get("refresh_token"):
            raise
        token = refresh_access_token(tok["refresh_token"])
        info = call(token, "loadCodeAssist", metadata)
    project = info.get("cloudaicompanionProject")
    models = call(token, "fetchAvailableModels", {"project": project} if project else {})
    percent, reset, rows = summarize(models.get("models") or {})
    if percent is None:
        raise HostError("agyNoQuota", json.dumps(models)[:500])
    tier = (info.get("paidTier") or info.get("currentTier") or {}).get("name")
    return {"ok": True, "email": cred.get("id_token_email"), "tier": tier,
            "percentUsed": percent, "resetTime": reset, "models": rows}


def reply():
    try:
        return get_quota()
    except HostError as e:
        return {"ok": False, "error": e.code, "detail": e.detail}
    except Exception as e:  # never leave the extension waiting without an answer
        return {"ok": False, "error": "agyHttpError", "detail": repr(e)}


def main():
    if "--test" in sys.argv:
        print(json.dumps(reply(), indent=1, ensure_ascii=False))
        return
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) == 4:
        sys.stdin.buffer.read(struct.unpack("<I", raw_len)[0])  # request content is unused
    out = json.dumps(reply()).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(out)) + out)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()

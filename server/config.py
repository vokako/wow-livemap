"""Configuration: config.json next to this project (or the path in LIVEMAP_CONFIG). See config.example.json."""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _expand(p):
    return os.path.abspath(os.path.expanduser(os.path.expandvars(p))) if p else p


def load(path=None):
    path = path or os.environ.get("LIVEMAP_CONFIG") or os.path.join(ROOT, "config.json")
    with open(path) as f:
        c = json.load(f)
    c.setdefault("bind", "127.0.0.1")
    c.setdefault("port", 8790)
    c["cache"] = _expand(c.get("cache") or os.path.join(ROOT, "cache"))
    c.setdefault("poll", {})
    c["poll"] = {"watched_s": 10, "idle_s": 30, "busy_s": 120, "status_s": 30, **c["poll"]}
    chars = []
    for i, ch in enumerate(c.get("characters") or []):
        ch = dict(ch)
        ch.setdefault("short", "abcdefghij"[i] if i < 10 else str(i))
        if ch.get("token_file"):
            ch["token_file"] = _expand(ch["token_file"])
        chars.append(ch)
    if not chars:
        raise SystemExit("config: 'characters' is empty (one entry per character; at least one needs a token)")
    c["characters"] = chars
    c["obs_dir"] = _expand(c.get("obs_dir")) if c.get("obs_dir") else None
    lb = c.get("leaderboard") or None
    if lb and lb.get("login_file"):
        lb["login_file"] = _expand(lb["login_file"])
    c["leaderboard"] = lb
    return c


def token(ch):
    """A character's API token: from its token_file (must be chmod 600) or the env var named in token_env."""
    if ch.get("token_env"):
        t = os.environ.get(ch["token_env"], "").strip()
        if t:
            return t
    p = ch.get("token_file")
    if not p:
        return None
    if os.stat(p).st_mode & 0o077:
        raise SystemExit("token file %s must be chmod 600" % p)
    with open(p) as f:
        return f.read().strip()

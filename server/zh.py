"""Chinese labels for English game names (data/zh.json). Never raises: unknown text comes back as None."""
import json
import os
import re

_D = json.load(open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "zh.json"),
                    encoding="utf-8"))
ZONES, WORDS, SUBS = _D["zones"], _D["words"], _D["subs"]
_cache = {}


def norm(s):
    return re.sub(r"[^a-z]", "", (s or "").lower())


def zone(name):
    """'Redridge Mountains' / 'Redridge' / 'SearingGorge' -> '赤脊山'; None when unknown."""
    return ZONES.get(norm(name)) if name else None


def name(en):
    """Creature / NPC name -> (zh or None, hint or None). zh only when every word is in the glossary;
    hint = the Chinese of the last known word (the head noun in English names)."""
    if not en:
        return None, None
    r = _cache.get(en)
    if r is None:
        words = re.findall(r"[A-Za-z']+", en)
        zh = [WORDS.get(w.lower().strip("'")) for w in words]
        full = "".join(z for z in zh if z) if words and all(z is not None for z in zh) else None
        hint = next((z for z in reversed(zh) if z), None)
        r = _cache[en] = (full or None, None if full else hint)
    return r


def sub(s):
    return SUBS.get(s) if s else None

# livemap — a live 2D map for your agent-arena party

A small local web app that shows where your characters are on the WoW 1.12 agent arena, and what is around
them. It also replays the last 48 hours. It only **reads** from the game API (`party`, `status`, `look`).
It never acts, so it can run next to your bot.

![livemap demo: a made-up party of five in the Arathi Highlands, vector map, creatures around them](docs/screenshot.png)

- **Live view**: each member with hp, power, level and zone. The creatures and objects around you show who
  is fighting you, what you killed and what still has loot. Marks for dead / ghost and the corpse run appear
  if you have a spectator stream (see below). The camera follows the party.
- **Vector map** built from your own 1.12.1 client: coastlines, height shading, cliffs, lakes and rivers,
  roads, zone and subzone borders with level ranges, flight masters and flight paths. **Dungeons and raids**
  get floor plans; the floors above you fade out, so the level you stand on is the clear one.
- **Search** for zones, places, dungeons, flight masters, innkeepers, trainers and vendors. Chinese or English
  both work.
- **Replay**: pick a zone stay or a time range and play it at 1×, 4×, 16× or 60×. Positions, hp, deaths and
  the creatures seen are recorded locally.
- **Bilingual** labels (中文 + English) throughout.
- Optional **top bar** with your team's score, rank, gap to the next team and points per hour, from the
  leaderboard site.

No build step for the page (plain ES modules). The server is Python 3 standard library. Building the maps also
needs `numpy` and `opencv-python`.

## 1. Configure

    cp config.example.json config.json
    chmod 600 ~/.wow/a.token          # the API token of ONE of your characters (the same one your agent uses)

`config.json` (git-ignored):

| key | what |
|---|---|
| `api_url` | the game API URL your agents use (the MCP endpoint) |
| `characters` | your party in display order. `name` is required. Optional: `class`, `role` (tank / healer / melee / ranged), `short` (a letter for the marker) and `label` (a name the page shows instead of the real one, for screenshots or streams). **At least one** character needs `token_file` (a chmod-600 file) or `token_env` (an environment variable name). Set `client_id` to the same `X-Client-Id` your bot uses for that account, so the read calls share its lease. |
| `poll` | seconds between reads: `watched_s` while a browser has the page open (10), `idle_s` otherwise (30), `busy_s` after the server said it is busy (120, for 15 min), `status_s` for the zone (30) |
| `obs_dir` | optional: a directory of AgentCam spectator records (`YYYYMMDD-HH.tsv`, see benilla `addons/AgentCam/OBS_PROTOCOL.md`). While it is fresh, the app does not call `party` and shows ghosts, targets and casts. |
| `leaderboard` | optional: `{"base": "https://…/leaderboard/", "login_file": "~/.wow/leaderboard-login.json", "team": "YOURTEAM"}` for the score bar and the image maps. The login file holds the JSON body of the site's login request. The team name stays on your machine. |
| `cache` | where recordings and maps go (`./cache`) |
| `bind`, `port` | `127.0.0.1`, `8790`. Keep it local unless you know why. |

## 2. Build the vector maps (once, from your own client)

The maps are made from the terrain files of **your own** WoW 1.12.1 (build 5875) install. This repository
ships no game data.

    build/make_maps.sh "/path/to/World of Warcraft/Data"

The script builds `benilla-extract` from [DamonDeng/benilla](https://github.com/DamonDeng/benilla) (needs
Rust / cargo), extracts the continent ADTs and a few DBC tables, and writes `cache/vec/` (about 30 MB). It
takes about 1 minute for the continents and 5 minutes for the dungeons. Afterwards the app needs only
`cache/vec/`; you can delete `cache/work/` and the client is not used again.

Without built maps the app still runs. It shows the image maps if a leaderboard is configured, or a plain
grid otherwise.

## 3. Run

    python3 -u server/app.py
    # open http://127.0.0.1:8790/

Your own additions (extra info cells, rows per member, your own busy signal) go in a module outside the repo:
`python3 -u server/app.py --ext ~/my_ext.py` (or `LIVEMAP_EXT`). The hooks are listed in `server/app.py` `load_ext`.

To try it without a token or a game account: `python3 -u server/demo.py` shows a made-up party (the screenshot
above). It makes no network calls.

## Load on the game server

The app talks only to your own server process, and that process makes the only game-API calls. Each read
round is one `party` call and one `look` call, plus one `status` call every 30 s. Reads run every 10 s while a
browser has the page open and every 30 s otherwise. A `server busy` answer (or HTTP 429 / 5xx) slows the app
to one round per 120 s for 15 minutes. Each character uses one keep-alive HTTPS connection; there is no new
TLS handshake per call. The leaderboard is read once per 5 minutes, and map images are fetched once and then
cached. Please keep these defaults on a shared server.

## What you see / what you do not

- From the API alone, `party` has no class, target, cast or ghost state. Put `class` in the config. Death is
  shown when hp is 0. A spectator stream fills in the rest.
- Creatures come from the `look` of one living member that has a token. When the party is spread out, you
  see only that member's surroundings.
- Creature and NPC names are translated word by word from `data/zh.json`. Unknown words stay English, with a
  hint.

## Layout

| path | what |
|---|---|
| `server/app.py` | HTTP server and routes (listed in its docstring) |
| `server/poller.py` | the only code that calls the game API (read tools only) |
| `server/game.py` | minimal MCP `tools/call` client: keep-alive, server-busy aware |
| `server/obs.py` | party records (live tail, replay frames, zone stays) |
| `server/catalog.py`, `server/lb.py`, `server/maps.py` | search, score bar, image maps (optional leaderboard) |
| `server/zh.py`, `data/zh.json` | Chinese names: zones and a word glossary |
| `data/npcs.json` | NPC names, services and spawn points from cmangos classic-db (GPL-2.0) |
| `build/` | map builder: ADT / WMO / DBC readers, `vectorize.py` (continents), `dungeons.py` (instances) |
| `web/` | the page: `index.html`, `app.css`, `js/` (`render.js` canvas, `vector.js` map layers) |
| `tests/` | `python3 -m unittest discover tests` |

## 中文说明（简要）

这是一个本地运行的网页地图，用来看自己队伍在竞技场里的实时位置、周围的怪和最近 48 小时的回放。它只读游戏接口，不做任何操作，可以和你的机器人同时运行。

1. 复制 `config.example.json` 为 `config.json`，填好游戏接口地址和队伍角色名。至少给一个角色配置 token 文件（权限设为 600）。
2. 用你自己的 1.12.1 客户端生成矢量地图：`build/make_maps.sh "<客户端>/Data"`。本仓库不附带任何游戏数据。
3. 运行 `python3 -u server/app.py`，然后在浏览器打开 http://127.0.0.1:8790/ 。

默认读取频率很低：有人看页面时每 10 秒一次，没人看时 30 秒一次；服务器报忙时自动放慢到 120 秒一次。共享服务器上请保持默认值。

## Credits and license

MIT (see LICENSE). The data readers follow the formats documented in
[benilla](https://github.com/DamonDeng/benilla), whose `benilla-extract` does the archive work, and whose
AgentCam protocol is the record format here. NPC data: cmangos classic-db (GPL-2.0). World of Warcraft is a
trademark of Blizzard Entertainment; this project ships none of its files.

"""Extract only named effort levels from the pinned Kivio model database."""
import json
import pathlib
import urllib.request

REVISION = "36e13c7e24e0a1b4be266c2d90b533abf969d2e4"
URL = f"https://raw.githubusercontent.com/kivio-app/kivio-models/{REVISION}/v1/modelDatabase.json"
OUTPUT = pathlib.Path(__file__).resolve().parents[1] / "modules/kivio-agent/android/src/main/resources/kivio-efforts.json"


def extract(data):
    assert data["_meta"]["schemaVersion"] == 1
    groups = {}
    for model, entry in sorted(data.items()):
        # Off is an independent capability, not an additional reasoning level.
        # The local OpenAI-compatible adapter encodes it as none. The Link
        # protocol uses off and is resolved by the connected desktop instead.
        efforts = list(entry.get("reasoningEfforts") or [])
        if entry.get("thinkingOff") is True:
            efforts.insert(0, "none")
        if not efforts or entry.get("capabilities", {}).get("reasoning") is False:
            continue
        assert all(isinstance(level, str) and level.isascii() and level.isalnum() for level in efforts)
        groups.setdefault(tuple(efforts), []).append(model)
    return {
        "source": URL,
        "version": data["_meta"]["version"],
        "groups": [{"values": list(values), "models": ids} for values, ids in groups.items()],
    }


if __name__ == "__main__":
    with urllib.request.urlopen(URL, timeout=20) as response:
        catalog = extract(json.load(response))
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8", newline="\n")

"""Dump the reference checker's member views after every step of sequence fixtures.

Imports tools/stream_session.py unmodified and walks its Sequence model one step at a
time, printing what each member's `expect` would see (for the show scope and every
owner scope). The TypeScript replay compares its own engine's views with these.

usage: python3 scripts/py_views.py FIXTURE.json [...]   -> one JSON document per line
"""
import importlib.util
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("stream_session", ROOT / "tools" / "stream_session.py")
ss = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ss)


def picture(seq, alias, scope, t):
    view = seq.views[alias]
    got = {
        "epoch": view.epoch.get(scope),
        "holder": seq.alias.get(view.holder.get(scope)),
        "leads": view.leads.get(scope) is not None,
        "standby": view.standby.get(scope, False),
        "conflict": view.conflict.get(scope, False),
        "hides": sorted(seq.label(k, f) for k, f in view.hides),
        "applied": list(view.applied),
        "refused": list(view.refused),
        "moved_to": seq.alias.get(view.moved_to.get(scope)),
        "told_unknown": view.told_unknown,
    }
    lease = view.lease.get(scope)
    if lease is None or scope not in view.rx_t:
        got["coordinator_unknown"] = True
    else:
        got["coordinator_unknown"] = view.leads.get(scope) is None and t - view.rx_t[scope] > lease["valid_for_ms"]
    return got


def run(path):
    fx = json.loads(pathlib.Path(path).read_text())
    seq = ss.Sequence(fx)
    scopes = ["show"] + [f"owner:{o['id']}" for o in fx["owners"].values()]
    views, error = [], None
    for index, step in enumerate(fx["steps"]):
        try:
            seq.step(step["t"], step)
        except ss.SequenceError as e:
            error = f"step {index}: {e}"
            break
        views.append({a: {s: picture(seq, a, s, step["t"]) for s in scopes} for a in fx["members"]})
    return {"file": pathlib.Path(path).name, "error": error, "views": views}


if __name__ == "__main__":
    for p in sys.argv[1:]:
        print(json.dumps(run(p)))

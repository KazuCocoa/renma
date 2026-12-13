"""External adapter for the list-page task. Run from a committed checkout."""
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def output(*args, **kwargs):
    return subprocess.check_output(args, cwd=ROOT, **kwargs)


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def eligible(asset):
    meta = asset["metadata"]
    return (meta.get("status") == "stable" and bool(meta.get("owner"))
            and meta.get("supersededBy") == [])


def one(items, description):
    values = list(items)
    if len(values) != 1:
        raise ValueError(f"expected exactly one {description}, found {len(values)}")
    return values[0]


def run(handoff=False):
    revision = output("git", "rev-parse", "HEAD").decode().strip()
    if output("git", "status", "--porcelain", "--untracked-files=all", "--", HERE):
        raise ValueError("commit the experiment before replay")
    catalog = json.loads(output("node", "dist/index.js", "catalog", HERE, "--format", "json"))
    if any(d["severity"] == "error" for d in catalog["diagnostics"]):
        raise ValueError("catalog has errors")
    assets = catalog["catalog"]["assets"]
    skills = [a for a in assets if a["kind"] == "skill"]
    selected = [one((a for a in skills if eligible(a) and tag in a["metadata"]["tags"]), tag)
                for tag in ("test-design", "review")]
    edges = catalog["catalog"]["dependencies"]
    loaded = {}
    documents = {}

    def read(path, identity, expected=None):
        local = (HERE / path).resolve()
        relative = local.relative_to(HERE).as_posix()
        data = local.read_bytes()
        if data != output("git", "show", f"{revision}:{local.relative_to(ROOT)}"):
            raise ValueError(f"revision mismatch for {relative}")
        actual = digest(data)
        if expected is not None and actual != expected:
            raise ValueError(f"catalog digest mismatch for {relative}")
        loaded[identity] = {"path": relative, "sha256": actual}
        if handoff:
            documents[identity] = data.decode()
        return data

    targets = set()
    for skill in selected:
        edge = one((e for e in edges if e["from"] == skill["id"]), "declared dependency")
        binding = one(edge.get("bindings", []), "version binding")
        if edge["declaration"] != "requires_context" or not binding["satisfied"]:
            raise ValueError("unmatched required Context")
        targets.add(edge["to"])
    target = one(targets, "shared Context ID")
    context = one((a for a in assets if a["id"] == target), target)
    if context["kind"] != "context" or not eligible(context):
        raise ValueError("ineligible Context")
    for skill in selected:
        read(skill["sourcePath"], skill["id"], skill["contentHash"])
    pointer = read(context["sourcePath"], target, context["contentHash"]).decode()
    link = one(re.findall(r"\[authoritative decision\]\(([^)]+)\)", pointer), "decision link")
    source = Path(context["sourcePath"]).parent / link
    decision = read(source, "decision")
    if handoff:
        return {"revision": revision, "adapterReads": loaded, "documents": documents}
    result = json.loads(output(sys.executable, "-B", HERE / "verify.py", input=decision))
    proposal = None
    if result["missingNegativeOffsetExample"]:
        proposal = {
            "owner": context["metadata"]["owner"], "target": loaded["decision"]["path"],
            "question": "Should a negative offset be rejected or normalized to zero?",
            "requestedChange": "Specify the behavior and add a negative-offset example.",
        }
    return {
        "revision": revision, "availableSkills": [s["id"] for s in skills],
        "excluded": [{"id": s["id"], "status": s["metadata"].get("status")}
                     for s in skills if not eligible(s)],
        "declared": [[e["from"], e["declaration"], e["to"]] for e in edges],
        "selected": [s["id"] for s in selected], "adapterReads": loaded,
        "observedVerifier": "verify.py (Python unittest)", "verification": result,
        "proposal": proposal, "humanApproval": "pending",
    }


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--handoff", action="store_true", help="print verified documents for an interactive agent")
    print(json.dumps(run(parser.parse_args().handoff), indent=2))

#!/usr/bin/env python3
# model-push.py: the agent side of a model doc (MODEL-DOCS-SPEC CAD1e, kept outside the repo in the research folder
# `people-and-agents-platform/MODEL-DOCS-SPEC.md`). It runs on the maker's own machine: pull a model's source text,
# push it back with the mesh the maker built from it, post step notes, and watch a source file to rebuild and push on
# every save. The Commons never runs a member's code; this helper runs the maker's own command, on the maker's machine.
#
# Why: two agents on one part must never overwrite each other's text (the spec's critic finding 1), and the server's
# "Matches the text" badge is a SHA-256 of the text's exact UTF-8 bytes, so the file must go up byte for byte.
#   - The pull record `part.py.commons.json` ({docId, version, sha256}) is the base of every local edit. A source write
#     sends the record's version as `baseVersion`; on a 409 the helper stops with the pull sentence and never retries
#     with a newer version.
#   - Exact bytes: the source is read and written with encoding="utf-8", newline="" and no BOM (refused), hashed
#     exactly as sent. CRLF stays CRLF.
#   - The key comes from --key-file or COMMONS_KEY, never from argv (it would sit in shell history and `ps`).
#   - `watch` pushes at most once every 10 s (the API takes 6 builds a minute per model from an agent) and posts a
#     failed build carrying only the last line of the error, with anything path-shaped replaced by `<path>`.
# How to tell it works: `python tools/test_model_push.py` (stub-server cases always; the live cases, the race among
#   them, when COMMONS_TEST_API names a throwaway dev API with models on). docs/AGENTS.md "Working on a model" is the
#   guide; apps/api/src/models/agents-doc.test.ts holds its sentences and this file's against the API's code.
# What makes it stale: CAD11 (`--view view.glb`, a second file), CAD2 (the claim, 3MF and STEP), CAD3 (MCP tools), a
#   change to the build protocol in apps/api/src/models/ or to D1b's PUT /docs/:id/text.
#
# Python 3.9 or later, standard library only.
#
# Usage (the API base from --api or COMMONS_API, e.g. http://127.0.0.1:3000; the key from --key-file or COMMONS_KEY):
#   model-push.py pull  --doc ID --out part.py
#   model-push.py push  --doc ID --source part.py --stl part.stl [--note "..."] [--param name=value ...] [--build-only]
#   model-push.py note  --doc ID "added the mounting holes" [--source part.py]
#   model-push.py watch --doc ID --source part.py --run "python part.py" --stl out/part.stl [--build-only]
#                       [--no-error-text] [--note "..."] [--param name=value ...] [--once] [--max-builds N]
# Exit codes: 0 done; 1 the API refused (its sentence is printed); 2 a local problem (no pull record, a BOM, a missing
# file, no key); 3 the doc changed since the pull (the pull sentence).
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

API_PREFIX = "/api/v1"
# The API's agent bucket is 6 builds a minute per model (apps/api/src/models/limits.ts model.build.agent.min).
MIN_GAP_S = 10
# MODEL_LIMITS.errorChars (packages/shared/src/models.ts).
ERROR_CHARS = 2000
POLL_S = 0.25
BOM_CHAR = chr(0xFEFF)

# The spec's sentences, word for word (MODEL-DOCS-SPEC CAD1e).
PULL_FIRST = "Pull first, so I know which version your file started from."
CHANGED_SINCE = "Someone changed the doc since you pulled version {v}. Pull, merge your change, and push again."
BOM = "{name} starts with a byte-order mark; save it as UTF-8 without BOM"
BUILD_UP = "build {n} is up"
TOO_SLOW = "Your connection is too slow for an {mb} MB file; export at a coarser tolerance."
# The helper's own words (not in the spec).
BUILD_FAILED = "build {n} failed: {error}"
NO_ERROR_TEXT = "The build failed on the maker's machine (no error text sent)."
NO_STL = "The command finished but wrote no STL file."
NO_KEY = "No key: give --key-file or set COMMONS_KEY."
NO_API = "No API: give --api or set COMMONS_API."
NOT_UTF8 = "{name} isn't UTF-8 text"
OTHER_DOC = "{record} is for doc {other}, not {doc}. " + PULL_FIRST


class Stop(Exception):
    """Ends the command with a sentence and an exit code."""

    def __init__(self, sentence, code):
        super().__init__(sentence)
        self.sentence = sentence
        self.code = code


# ------------------------------------------------------------------ exact bytes


def sha256_text(text):
    """SHA-256 of the text's exact UTF-8, as the server hashes it (MODEL-DOCS-SPEC rule 4)."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def read_source(path):
    """The source as written: no newline folding, no BOM (refused), strict UTF-8."""
    name = os.path.basename(path)
    try:
        with open(path, "r", encoding="utf-8", newline="") as f:
            text = f.read()
    except FileNotFoundError:
        raise Stop("{} isn't there".format(name), 2)
    except UnicodeDecodeError:
        raise Stop(NOT_UTF8.format(name=name), 2)
    if text.startswith(BOM_CHAR):
        raise Stop(BOM.format(name=name), 2)
    return text


def write_source(path, text):
    """Writes the text byte for byte (newline="" turns no \n into \r\n, or back)."""
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)


def record_path(source):
    return source + ".commons.json"


def read_record(source, doc_id):
    path = record_path(source)
    try:
        with open(path, "r", encoding="utf-8") as f:
            rec = json.load(f)
    except (FileNotFoundError, ValueError):
        raise Stop(PULL_FIRST, 2)
    if not isinstance(rec, dict) or not isinstance(rec.get("version"), int) or not isinstance(rec.get("sha256"), str):
        raise Stop(PULL_FIRST, 2)
    if rec.get("docId") != doc_id:
        raise Stop(OTHER_DOC.format(record=os.path.basename(path), other=rec.get("docId"), doc=doc_id), 2)
    return rec


def write_record(source, doc_id, version, sha):
    with open(record_path(source), "w", encoding="utf-8", newline="\n") as f:
        json.dump({"docId": doc_id, "version": version, "sha256": sha}, f)
        f.write("\n")


# ------------------------------------------------------------------ the error line

_PATH_START = r"(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|%[A-Za-z_][A-Za-z0-9_]*%|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?[\\/]|/)"
# A quoted path: from the quote to the matching quote (so a path with spaces goes whole).
_QUOTED = re.compile(r"(['\"])" + _PATH_START + r"[^'\"\r\n]*\1")
# An unquoted path, up to a quote or space.
_WIN = re.compile(r"(?<![A-Za-z0-9])[A-Za-z]:[\\/][^'\"\s]*")
_UNC = re.compile(r"\\\\[^\\'\"\s]+\\[^'\"\s]*")
_TILDE = re.compile(r"(?<![\w])~[\\/][^'\"\s]*")
_ENVVAR = re.compile(r"%[A-Za-z_][A-Za-z0-9_]*%[^'\"\s]*|\$\{?(?:HOME|USERPROFILE|USER|USERNAME|TMPDIR|TEMP|TMP)\}?[^'\"\s]*")
# A POSIX absolute path: a slash at the start of a word followed by at least one more segment, or a named root.
_POSIX = re.compile(
    r"(?<![\w.:/\\<>])/(?:home|Users|root|tmp|var|opt|mnt|media|srv|private|Volumes|usr|etc)(?:/[^'\"\s]*)?"
    r"|(?<![\w.:/\\<>])/[^/'\"\s]+/[^'\"\s]*"
)


def scrub(line, env=None):
    """One line with anything shaped like an absolute path, and the user's home and name, replaced by <path>."""
    env = os.environ if env is None else env
    out = line.replace("\x00", "")
    out = _QUOTED.sub(lambda m: m.group(1) + "<path>" + m.group(1), out)
    for rx in (_UNC, _WIN, _TILDE, _ENVVAR, _POSIX):
        out = rx.sub("<path>", out)
    # Whatever is left of the home folders and the user's name (a relative path that names them, say).
    for name in ("USERPROFILE", "HOME"):
        val = (env.get(name) or "").strip()
        if len(val) >= 3:
            for form in {val, val.replace("\\", "\\\\"), val.replace("\\", "/")}:
                out = re.sub(re.escape(form), "<path>", out, flags=re.IGNORECASE)
    for name in ("USERNAME", "USER", "LOGNAME"):
        val = (env.get(name) or "").strip()
        if len(val) >= 2:
            out = re.sub(r"(?<![A-Za-z0-9])" + re.escape(val) + r"(?![A-Za-z0-9])", "<path>", out, flags=re.IGNORECASE)
    out = re.sub(r"(?:<path>[\\/]*){2,}", "<path>", out)
    return out[:ERROR_CHARS]


def last_error_line(stderr, stdout, code):
    """The last line that says something: stderr's, else stdout's, else the exit code."""
    for stream in (stderr, stdout):
        lines = [ln.strip() for ln in (stream or "").splitlines() if ln.strip()]
        if lines:
            return lines[-1]
    return "The command exited with code {}".format(code)


# ------------------------------------------------------------------ the API


class Api:
    def __init__(self, base, key, timeout=60):
        self.base = base.rstrip("/")
        self.key = key
        self.timeout = timeout

    def call(self, method, path, body=None, raw=None, content_type=None):
        """(status, json or None, headers). A refusal is returned, never raised; a network failure raises URLError."""
        url = self.base + API_PREFIX + path
        headers = {"Authorization": "Bearer " + self.key, "Accept": "application/json"}
        data = None
        if raw is not None:
            data = raw
            headers["Content-Type"] = content_type or "application/octet-stream"
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                text = res.read()
                return res.status, _json(text), dict(res.headers)
        except urllib.error.HTTPError as err:
            text = err.read()
            return err.code, _json(text), dict(err.headers or {})


def _json(text):
    if not text:
        return None
    try:
        return json.loads(text.decode("utf-8"))
    except ValueError:
        return {"error": text.decode("utf-8", "replace")[:300]}


def refusal(status, data):
    """The API's own sentence, with how long to wait on a 429."""
    msg = data.get("error") if isinstance(data, dict) else None
    msg = msg or "The API answered {}".format(status)
    if status == 429 and isinstance(data, dict) and data.get("retryAfter") is not None:
        msg += " (wait {} s before trying again)".format(data["retryAfter"])
    return "{}: {}".format(status, msg)


# ------------------------------------------------------------------ the commands


def parse_params(pairs):
    out = {}
    for pair in pairs or []:
        if "=" not in pair:
            raise Stop("--param takes name=value, not {!r}".format(pair), 2)
        name, value = pair.split("=", 1)
        if value in ("true", "false"):
            out[name] = value == "true"
        else:
            try:
                out[name] = int(value) if re.fullmatch(r"-?\d+", value) else float(value)
                if isinstance(out[name], float) and (out[name] != out[name] or out[name] in (float("inf"), float("-inf"))):
                    out[name] = value
            except ValueError:
                out[name] = value
    return out


def pull(api, doc_id, out):
    status, data, _ = api.call("GET", "/docs/{}".format(doc_id))
    if status != 200:
        raise Stop(refusal(status, data), 1)
    text = data["text"]
    write_source(out, text)
    write_record(out, doc_id, data["version"], sha256_text(text))
    print("pulled version {} into {}".format(data["version"], os.path.basename(out)))
    return data["version"]


def sync_source(api, doc_id, source, text, rec, build_only):
    """Writes the local text to the doc when it moved since the pull (baseVersion = the record's). The record after."""
    sha = sha256_text(text)
    if build_only or sha == rec["sha256"]:
        return rec
    status, data, _ = api.call("PUT", "/docs/{}/text".format(doc_id), {"text": text, "baseVersion": rec["version"]})
    if status == 409:
        raise Stop(CHANGED_SINCE.format(v=rec["version"]), 3)
    if status != 200:
        raise Stop(refusal(status, data), 1)
    rec = {"docId": doc_id, "version": data["version"], "sha256": sha}
    write_record(source, doc_id, rec["version"], sha)
    return rec


def post_build(api, doc_id, text, rec, stl_bytes=None, error=None, note=None, params=None):
    """POST /docs/:id/builds, then PUT the STL. Returns the build number."""
    body = {"source": text, "sourceVersion": rec["version"]}
    if note:
        body["note"] = note
    if params:
        body["params"] = params
    if error is not None:
        body["error"] = error
    else:
        body["files"] = [{"format": "stl", "size": len(stl_bytes), "sha256": hashlib.sha256(stl_bytes).hexdigest()}]
    status, data, _ = api.call("POST", "/docs/{}/builds".format(doc_id), body)
    if status != 201:
        raise Stop(refusal(status, data), 1)
    build = data["build"]
    if error is not None:
        return build["number"]
    path = data["uploads"][0]["path"]
    if path.startswith(API_PREFIX):
        path = path[len(API_PREFIX):]
    try:
        status, data, _ = api.call("PUT", path, raw=stl_bytes)
    except (urllib.error.URLError, ConnectionError, TimeoutError, OSError):
        raise Stop(TOO_SLOW.format(mb=_mb(len(stl_bytes))), 1)
    if status == 408:
        raise Stop(TOO_SLOW.format(mb=_mb(len(stl_bytes))), 1)
    if status != 200:
        raise Stop(refusal(status, data), 1)
    return build["number"]


def _mb(n):
    return "{:.1f}".format(n / (1024 * 1024)).rstrip("0").rstrip(".")


def read_stl(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        raise Stop("{} isn't there".format(os.path.basename(path)), 2)


def push(api, args):
    rec = read_record(args.source, args.doc)
    text = read_source(args.source)
    stl = read_stl(args.stl)
    rec = sync_source(api, args.doc, args.source, text, rec, args.build_only)
    n = post_build(api, args.doc, text, rec, stl_bytes=stl, note=args.note, params=parse_params(args.param))
    print(BUILD_UP.format(n=n))


def note(api, args):
    body = {"text": args.text}
    if args.source:
        body["sourceVersion"] = read_record(args.source, args.doc)["version"]
    status, data, _ = api.call("POST", "/docs/{}/steps".format(args.doc), body)
    if status != 201:
        raise Stop(refusal(status, data), 1)
    print("step noted")


def _digest(path):
    try:
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def build_once(api, args, last_push):
    """
    One run of the maker's command and one push, no sooner than MIN_GAP_S after the last. Returns (the time of the push
    or None when nothing went, the digest of the source bytes this pass read).
    """
    wait = last_push + MIN_GAP_S - time.monotonic()
    if wait > 0:
        time.sleep(wait)
    rec = read_record(args.source, args.doc)
    text = read_source(args.source)
    before = sha256_text(text)
    try:
        os.remove(args.stl)  # so a command that fails quietly can't push the last run's mesh
    except OSError:
        pass
    run = subprocess.run(args.run, shell=True, capture_output=True)
    # The file changed while the command ran: the mesh may be from either text, so build again on the next pass.
    if sha256_text(read_source(args.source)) != before:
        return None, before
    stderr = run.stderr.decode("utf-8", "replace")
    stdout = run.stdout.decode("utf-8", "replace")
    error = None
    stl = None
    if run.returncode != 0:
        error = NO_ERROR_TEXT if args.no_error_text else scrub(last_error_line(stderr, stdout, run.returncode))
    else:
        try:
            with open(args.stl, "rb") as f:
                stl = f.read()
        except OSError:
            error = NO_STL
    rec = sync_source(api, args.doc, args.source, text, rec, args.build_only)
    n = post_build(api, args.doc, text, rec, stl_bytes=stl, error=error, note=args.note, params=parse_params(args.param))
    print(BUILD_FAILED.format(n=n, error=error) if error is not None else BUILD_UP.format(n=n), flush=True)
    return time.monotonic(), before


def watch(api, args):
    read_record(args.source, args.doc)  # pull first, before anything runs
    if args.once:
        build_once(api, args, -MIN_GAP_S)
        return
    last_push = -MIN_GAP_S
    pushed = 0
    seen = _digest(args.source)
    print("watching {} (Ctrl-C stops)".format(os.path.basename(args.source)), flush=True)
    while True:
        time.sleep(POLL_S)
        now = _digest(args.source)
        if now is None or now == seen:
            continue
        seen = now
        try:
            at, seen = build_once(api, args, last_push)
        except Stop as stop:
            if stop.code == 3:
                raise  # the doc moved since the pull: stop pushing, never overwrite
            # This one push was refused (a 429, a refused file, a BOM): say so and keep watching.
            print(stop.sentence, flush=True)
            last_push = time.monotonic()
            continue
        if at is not None:
            last_push = at
            pushed += 1
            if args.max_builds and pushed >= args.max_builds:
                return


# ------------------------------------------------------------------ main


def key_from(args):
    if args.key_file:
        try:
            with open(args.key_file, "r", encoding="utf-8") as f:
                key = f.read().strip()
        except OSError:
            raise Stop(NO_KEY, 2)
    else:
        key = (os.environ.get("COMMONS_KEY") or "").strip()
    if not key:
        raise Stop(NO_KEY, 2)
    return key


def parser():
    p = argparse.ArgumentParser(prog="model-push.py", allow_abbrev=False, description="Pull and push a Commons model doc's source and builds.")
    p.add_argument("--api", default=os.environ.get("COMMONS_API"), help="the site, e.g. http://127.0.0.1:3000 (or COMMONS_API)")
    p.add_argument("--key-file", help="a file holding the agent key (or COMMONS_KEY); never the key itself on the command line")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("pull", help="write the doc's text and its pull record")
    s.add_argument("--doc", required=True)
    s.add_argument("--out", required=True)

    s = sub.add_parser("push", help="write the source when it moved, then post a build with its STL")
    s.add_argument("--doc", required=True)
    s.add_argument("--source", required=True)
    s.add_argument("--stl", required=True)
    s.add_argument("--note")
    s.add_argument("--param", action="append", default=[])
    s.add_argument("--build-only", action="store_true", help="post the build without writing the source")

    s = sub.add_parser("note", help="post a step note")
    s.add_argument("--doc", required=True)
    s.add_argument("--source", help="name the pulled version the note is about")
    s.add_argument("text")

    s = sub.add_parser("watch", help="on each save, run your command and push (at most once every 10 s)")
    s.add_argument("--doc", required=True)
    s.add_argument("--source", required=True)
    s.add_argument("--run", required=True, help="your own build command, run on this machine")
    s.add_argument("--stl", required=True)
    s.add_argument("--note")
    s.add_argument("--param", action="append", default=[])
    s.add_argument("--build-only", action="store_true")
    s.add_argument("--no-error-text", action="store_true", help="a failed build carries no text of the error")
    s.add_argument("--once", action="store_true", help="build and push once now, then stop")
    s.add_argument("--max-builds", type=int, default=0, help="stop after this many pushes")
    return p


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        if not args.api:
            raise Stop(NO_API, 2)
        api = Api(args.api, key_from(args))
        if args.cmd == "pull":
            pull(api, args.doc, args.out)
        elif args.cmd == "push":
            push(api, args)
        elif args.cmd == "note":
            note(api, args)
        elif args.cmd == "watch":
            watch(api, args)
    except Stop as stop:
        print(stop.sentence, flush=True)
        return stop.code
    except KeyboardInterrupt:
        return 0
    except urllib.error.URLError as err:
        print("Couldn't reach {}: {}".format(args.api, scrub(str(err.reason))), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

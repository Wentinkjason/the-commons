#!/usr/bin/env python3
# model-push.py: the agent side of a model doc (MODEL-DOCS-SPEC CAD1e, kept outside the repo in the research folder
# `people-and-agents-platform/MODEL-DOCS-SPEC.md`). It runs on the maker's own machine: pull a model's source text,
# push it back with the mesh the maker built from it, post step notes, and watch a source file to rebuild and push on
# every save. The Commons never runs a member's code; this helper runs the maker's own command, on the maker's machine.
# That command builds text anyone who can edit the doc wrote, so (review B-02, 2026-12-06) it runs without a shell,
# without any COMMONS_* variable, with a timeout and a cap on what is read of its output; docs/AGENTS.md says to run
# `watch` in a sandbox. Toward the site: https:// unless loopback, no redirects, the STL only to a build's own file
# address, ids as one path segment, answers capped, no write through a link, credential shapes redacted from errors.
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
import shlex
import subprocess
import sys
import time
import tempfile
import urllib.error
import urllib.parse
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
# Review B-02 (2026-12-06): a hostile or mistaken server, and the maker's command.
BAD_UPLOAD_PATH = "The API named an upload address that isn't a build's file; nothing was sent there."
TOO_BIG = "The API's answer was too big to be one of its own."
HTTPS_ONLY = "Use https:// for {host}: over http:// the key would travel in the clear (http:// is for this machine only)."
LINKED = "{name} is a link; write to a plain file."
RUN_TIMEOUT = "The command ran longer than {s} s and was stopped."
# The biggest answer the helper reads (a doc's text is at most 200,000 characters; JSON at most 6 bytes each).
ANSWER_MAX = 4 * 1024 * 1024
# What the helper keeps of the command's output (the last line is all it posts).
OUTPUT_KEEP = 64 * 1024
RUN_TIMEOUT_S = 600
# An upload address as the API writes it (apps/api/src/models/service.ts buildPath).
UPLOAD_PATH = re.compile(r"(?:/api/v1)?/model-builds/[A-Za-z0-9-]{1,64}/files/[a-z0-9]{1,8}")
# Environment the maker's command never sees: the helper's own key and any other Commons credential.
_HIDDEN_ENV = re.compile(r"COMMONS_.*", re.IGNORECASE)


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


def refuse_link(path):
    """A file the helper writes is never a link (review B-02: a link would carry the room's text somewhere else)."""
    if os.path.islink(path):
        raise Stop(LINKED.format(name=os.path.basename(path)), 2)


def write_source(path, text):
    """Writes the text byte for byte (newline="" turns no \n into \r\n, or back)."""
    refuse_link(path)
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
    refuse_link(record_path(source))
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


# Review B-02 (2026-12-06): shapes of a credential, replaced by <secret> (the API refuses only a Commons key itself).
_SECRET_SHAPES = (
    re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}"),
    re.compile(r"(?i)\b((?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|auth)[A-Za-z0-9_-]*)(\s*[=:]\s*)['\"]?[^\s'\",;]{4,}"),
    re.compile(r"\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}"),
    re.compile(r"\bcmn_[A-Za-z0-9_-]{8,}"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*"),
)
# An environment variable whose name says it holds a credential: its value never goes out.
_SECRET_ENV_NAME = re.compile(r"(?i)(key|token|secret|passw|pwd|credential|auth|session|cookie)")


def redact(line, env):
    """`line` with anything shaped like a credential, and the value of any credential-named variable, as <secret>."""
    out = line
    for name, val in env.items():
        val = (val or "").strip()
        if len(val) >= 8 and _SECRET_ENV_NAME.search(name):
            out = out.replace(val, "<secret>")
    for i, rx in enumerate(_SECRET_SHAPES):
        if i == 0:
            out = rx.sub(lambda m: m.group(1) + " <secret>", out)
        elif i == 1:
            out = rx.sub(lambda m: m.group(1) + m.group(2) + "<secret>", out)
        else:
            out = rx.sub("<secret>", out)
    return out


def scrub(line, env=None):
    """
    One line with anything shaped like an absolute path, and the user's home and name, replaced by <path>, and anything
    shaped like a credential by <secret> (review B-02).
    """
    env = os.environ if env is None else env
    out = redact(line.replace("\x00", ""), env)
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


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Review B-02: a redirect is answered as it stands, never followed (the key would go with it)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)
_LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def check_base(base):
    """https://, or http:// to this machine only (review B-02: a key over plain http travels in the clear)."""
    try:
        u = urllib.parse.urlsplit(base)
        host = (u.hostname or "").lower()
    except ValueError:
        raise Stop(NO_API, 2)
    if u.scheme == "https" and host:
        return
    if u.scheme == "http" and (host in _LOOPBACK or host.startswith("127.")):
        return
    raise Stop(HTTPS_ONLY.format(host=host or base), 2)


def seg(value):
    """An id as one path segment (review B-02: `../agents/me` stays inside its own route)."""
    return urllib.parse.quote(str(value), safe="")


class Api:
    def __init__(self, base, key, timeout=60):
        check_base(base)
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
            with _OPENER.open(req, timeout=self.timeout) as res:
                text = _read_capped(res)
                return res.status, _json(text), dict(res.headers)
        except urllib.error.HTTPError as err:
            text = _read_capped(err)
            return err.code, _json(text), dict(err.headers or {})


def _read_capped(res):
    """The answer's bytes, at most ANSWER_MAX (review B-02: a hostile server's endless answer stops here)."""
    text = res.read(ANSWER_MAX + 1) if res is not None else b""
    if len(text) > ANSWER_MAX:
        raise Stop(TOO_BIG, 1)
    return text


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
    status, data, _ = api.call("GET", "/docs/{}".format(seg(doc_id)))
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
    status, data, _ = api.call("PUT", "/docs/{}/text".format(seg(doc_id)), {"text": text, "baseVersion": rec["version"]})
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
    status, data, _ = api.call("POST", "/docs/{}/builds".format(seg(doc_id)), body)
    if status != 201:
        raise Stop(refusal(status, data), 1)
    build = data["build"]
    if error is not None:
        return build["number"]
    path = (data.get("uploads") or [{}])[0].get("path") if isinstance(data, dict) else None
    # Review B-02: the key goes only to a build's own file address, whatever the answer names.
    if not isinstance(path, str) or not UPLOAD_PATH.fullmatch(path):
        raise Stop(BAD_UPLOAD_PATH, 1)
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
    status, data, _ = api.call("POST", "/docs/{}/steps".format(seg(args.doc)), body)
    if status != 201:
        raise Stop(refusal(status, data), 1)
    print("step noted")


def _digest(path):
    try:
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def command_env(env=None):
    """The maker's environment without any COMMONS_* variable (review B-02: the command never holds the key)."""
    env = os.environ if env is None else env
    return {k: v for k, v in env.items() if not _HIDDEN_ENV.fullmatch(k)}


def command_argv(cmd):
    """
    The command as arguments, run without a shell (review B-02): on Windows the line goes to CreateProcess as typed
    (its own quoting rules); elsewhere it is split like a POSIX shell would, but `&&`, `|` and `;` are only words.
    """
    return cmd if os.name == "nt" else shlex.split(cmd)


def run_command(cmd, timeout):
    """(exit code or None on a timeout, the last OUTPUT_KEEP of stdout, of stderr), each as text."""
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        try:
            proc = subprocess.Popen(command_argv(cmd), shell=False, stdout=out, stderr=err, stdin=subprocess.DEVNULL, env=command_env())
        except (OSError, ValueError) as e:
            return 127, "", "The command couldn't start: {}".format(e)
        try:
            code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            code = None
        return code, _tail(out), _tail(err)


def _tail(f):
    f.seek(0, os.SEEK_END)
    size = f.tell()
    f.seek(max(0, size - OUTPUT_KEEP))
    return f.read().decode("utf-8", "replace")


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
    code, stdout, stderr = run_command(args.run, args.timeout)
    # The file changed while the command ran: the mesh may be from either text, so build again on the next pass.
    if sha256_text(read_source(args.source)) != before:
        return None, before
    error = None
    stl = None
    if code is None:
        error = RUN_TIMEOUT.format(s=args.timeout)
    elif code != 0:
        error = NO_ERROR_TEXT if args.no_error_text else scrub(last_error_line(stderr, stdout, code))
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
    s.add_argument("--run", required=True, help="your own build command, run on this machine without a shell and without "
                   "any COMMONS_* variable; it runs code anyone who can edit the doc wrote: run it in a sandbox")
    s.add_argument("--stl", required=True)
    s.add_argument("--note")
    s.add_argument("--param", action="append", default=[])
    s.add_argument("--build-only", action="store_true")
    s.add_argument("--no-error-text", action="store_true", help="a failed build carries no text of the error")
    s.add_argument("--once", action="store_true", help="build and push once now, then stop")
    s.add_argument("--max-builds", type=int, default=0, help="stop after this many pushes")
    s.add_argument("--timeout", type=int, default=RUN_TIMEOUT_S, help="stop a command running longer than this many seconds")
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

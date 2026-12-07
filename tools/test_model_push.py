#!/usr/bin/env python3
# test_model_push.py: unittest for tools/model-push.py (MODEL-DOCS-SPEC CAD1e).
# Why: the helper is what keeps two agents from overwriting each other's text (the spec's critic finding 1) and what
#   makes "Matches the text" true byte for byte; it runs on makers' machines, outside npm test, so it has its own tests.
# What it runs:
#   - Always: the error-line scrubber, the params, the key rule, and every command against a stub API in this process
#     (exact bytes and CRLF, the BOM refusal, the pull record and how it moves, the 409 stop that never retries, the
#     build-only path, watch's 10 s gap, its failed builds, scrubbed and with --no-error-text, and its stop on a 409).
#   - With COMMONS_TEST_API set to a throwaway dev API with models on (never the real one): the spec's hand-run cases
#     against the real routes: the race (two helpers pull one version; the second push is the 409 and the doc keeps
#     the first one's text), CRLF (Matches the text, and a pull writes the same bytes back), a moved doc (--build-only
#     reads Behind the text, never "isn't in the doc"), and the scrubbed error (a script opening a missing file under
#     the home folder posts `<path>` and no user name).
# How to tell it works: `python tools/test_model_push.py` passes (the live class is skipped without COMMONS_TEST_API;
#   it prints the docs and builds it made). Python 3.9 or later, standard library only.
# What makes it stale: a change to model-push.py's commands or sentences, or to the build protocol (CAD11, CAD2).
import hashlib
import importlib.util
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.dont_write_bytecode = True  # no tools/__pycache__ from loading the helper below
HERE = os.path.dirname(os.path.abspath(__file__))
HELPER = os.path.join(HERE, "model-push.py")
_spec = importlib.util.spec_from_file_location("model_push", HELPER)
mp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mp)

BS = chr(92)  # a backslash, built so no editor or shell rewrites it


def tetra_stl(scale=10.0):
    """A small binary STL (a tetrahedron), as a maker's exporter would write it."""
    v = [(0, 0, 0), (scale, 0, 0), (0, scale, 0), (0, 0, scale)]
    faces = [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]
    out = bytearray(b"test part".ljust(80, b"\0"))
    out += struct.pack("<I", len(faces))
    for a, b, c in faces:
        out += struct.pack("<3f", 0, 0, 0)
        for i in (a, b, c):
            out += struct.pack("<3f", *v[i])
        out += b"\0\0"
    return bytes(out)


def run_helper(args, env_extra=None, cwd=None, timeout=120):
    env = dict(os.environ)
    env.pop("COMMONS_KEY", None)
    env.update(env_extra or {})
    p = subprocess.run([sys.executable, HELPER] + args, env=env, cwd=cwd, capture_output=True, timeout=timeout)
    return p.returncode, (p.stdout + p.stderr).decode("utf-8", "replace")


def sha(b):
    return hashlib.sha256(b).hexdigest()


# ====================================================================== the scrubber and small rules


class ScrubTest(unittest.TestCase):
    ENV = {"USERPROFILE": "C:" + BS + "Users" + BS + "jason", "HOME": "/home/jason", "USERNAME": "jason"}

    def s(self, line):
        return mp.scrub(line, self.ENV)

    def test_the_spec_example(self):
        line = "FileNotFoundError: [Errno 2] No such file or directory: 'C:" + BS + "Users" + BS + "jason" + BS + "parts" + BS + "x.step'"
        self.assertEqual(self.s(line), "FileNotFoundError: [Errno 2] No such file or directory: '<path>'")
        # Python's repr doubles each backslash: the same answer.
        doubled = line.replace(BS, BS + BS)
        self.assertEqual(self.s(doubled), "FileNotFoundError: [Errno 2] No such file or directory: '<path>'")

    def test_path_shapes(self):
        cases = {
            "OSError: cannot open C:/Users/jason/my_parts/x.step now": "OSError: cannot open <path> now",
            "a quoted path with spaces: \"D:" + BS + "my parts" + BS + "x.py\" here": "a quoted path with spaces: \"<path>\" here",
            "error at " + BS + BS + "server" + BS + "share" + BS + "x.py line 3": "error at <path> line 3",
            "IOError: /home/jason/x.step missing": "IOError: <path> missing",
            "under /Users/bob/a and /root": "under <path> and <path>",
            "from /opt/tools/lib/x.so": "from <path>",
            "see %USERPROFILE%" + BS + "x.py": "see <path>",
            "and ~/parts/x": "and <path>",
            "and $HOME/x": "and <path>",
        }
        for line, want in cases.items():
            self.assertEqual(self.s(line), want, line)

    def test_names_and_plain_text(self):
        self.assertEqual(self.s("jason's file failed (jasonx stays)"), "<path>'s file failed (jasonx stays)")
        for keep in ("ZeroDivisionError: division by zero", "ValueError: width 1/2 too small and/or ratio 3/4",
                     "StdFail_NotDone: BRep_API: command not done"):
            self.assertEqual(self.s(keep), keep)

    def test_one_line_at_most_2000_characters(self):
        self.assertEqual(len(self.s("x" * 5000)), 2000)
        self.assertEqual(mp.last_error_line("Traceback\n  File x\nValueError: bad\n\n", "", 1), "ValueError: bad")
        self.assertEqual(mp.last_error_line("", "only stdout\n", 1), "only stdout")
        self.assertEqual(mp.last_error_line("", "", 3), "The command exited with code 3")


class SmallRulesTest(unittest.TestCase):
    def test_params(self):
        self.assertEqual(mp.parse_params(["w=60", "h=1.5", "hole=M3", "c=true", "d=false", "n=-2", "z=nan"]),
                         {"w": 60, "h": 1.5, "hole": "M3", "c": True, "d": False, "n": -2, "z": "nan"})
        with self.assertRaises(mp.Stop):
            mp.parse_params(["novalue"])

    def test_the_key_never_on_the_command_line(self):
        code, out = run_helper(["--api", "http://127.0.0.1:9", "--key", "ck_x", "pull", "--doc", "d", "--out", "x.py"])
        self.assertEqual(code, 2)
        self.assertIn("model-push.py: error:", out)  # refused, never read as --key-file's abbreviation
        code, out = run_helper(["--api", "http://127.0.0.1:9", "pull", "--doc", "d", "--out", "x.py"])
        self.assertEqual(code, 2)
        self.assertIn(mp.NO_KEY, out)

    def test_the_gap_is_the_api_bucket(self):
        self.assertEqual(mp.MIN_GAP_S, 10)  # 6 builds a minute per model for an agent (models/limits.ts)


# ====================================================================== a stub API


class Stub:
    """The four routes the helper calls, with D1b's baseVersion rule. Everything sent is kept."""

    KEY = "ck_stub_key_for_tests"

    def __init__(self, text="import cadquery as cq\n", version=3):
        self.text = text
        self.version = version
        self.requests = []
        self.builds = []
        self.files = {}
        self.steps = []
        self.lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _do(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n) if n else b""
                with stub.lock:
                    stub.requests.append((self.command, self.path, self.headers.get("Content-Type"), raw))
                    if self.headers.get("Authorization") != "Bearer " + Stub.KEY:
                        return self._send(401, {"error": "Sign in"})
                    return stub.route(self, self.command, self.path, raw)

            do_GET = do_PUT = do_POST = _do

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:{}".format(self.server.server_address[1])

    # Review B-02 (2026-12-06): a hostile server's moves, set per test.
    upload_path = None  # the uploads[0].path a build answer names (None: the real shape)
    redirect_to = None  # GET /docs/D answers 307 to this URL
    big_answer = 0  # GET /docs/D answers this many bytes of text

    def route(self, h, method, path, raw):
        if method == "GET" and path == "/api/v1/docs/D" and self.redirect_to:
            h.send_response(307)
            h.send_header("Location", self.redirect_to)
            h.send_header("Content-Length", "0")
            h.end_headers()
            return None
        if method == "GET" and path == "/api/v1/docs/D" and self.big_answer:
            return h._send(200, {"id": "D", "kind": "model", "text": "x" * self.big_answer, "version": self.version})
        if method == "GET" and path == "/api/v1/docs/D":
            return h._send(200, {"id": "D", "kind": "model", "text": self.text, "version": self.version})
        if method == "PUT" and path == "/api/v1/docs/D/text":
            body = json.loads(raw)
            if body["baseVersion"] != self.version:
                return h._send(409, {"error": "The doc changed since version {}, read it again".format(body["baseVersion"])})
            self.text = body["text"]
            self.version += 1
            return h._send(200, {"id": "D", "text": self.text, "version": self.version})
        if method == "POST" and path == "/api/v1/docs/D/builds":
            body = json.loads(raw)
            n = len(self.builds) + 1
            self.builds.append(body)
            if "error" in body:
                return h._send(201, {"build": {"id": "B{}".format(n), "number": n, "state": "failed"}, "uploads": []})
            return h._send(201, {"build": {"id": "B{}".format(n), "number": n, "state": "uploading"},
                                 "uploads": [{"format": "stl", "path": self.upload_path or "/api/v1/model-builds/B{}/files/stl".format(n)}]})
        m = re.fullmatch(r"/api/v1/model-builds/B(\d+)/files/stl", path)
        if method == "PUT" and m:
            n = int(m.group(1))
            declared = self.builds[n - 1]["files"][0]
            if h.headers.get("Content-Type") != "application/octet-stream":
                return h._send(415, {"error": "Send the file as application/octet-stream"})
            if sha(raw) != declared["sha256"] or len(raw) != declared["size"]:
                return h._send(400, {"error": "The file's SHA-256 doesn't match what the build said"})
            self.files[n] = raw
            return h._send(200, {"format": "stl", "state": "ready", "build": {"id": "B{}".format(n), "number": n}})
        if method == "POST" and path == "/api/v1/docs/D/steps":
            self.steps.append(json.loads(raw))
            return h._send(201, {"id": "S1"})
        return h._send(404, {"error": "Not found"})

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def text_puts(self):
        return [json.loads(r[3]) for r in self.requests if r[0] == "PUT" and r[1] == "/api/v1/docs/D/text"]


class StubCase(unittest.TestCase):
    def setUp(self):
        self.stub = Stub()
        self.dir = tempfile.mkdtemp(prefix="model-push-")
        self.src = os.path.join(self.dir, "part.py")
        self.stl = os.path.join(self.dir, "part.stl")
        with open(self.stl, "wb") as f:
            f.write(tetra_stl())
        self.env = {"COMMONS_API": self.stub.base, "COMMONS_KEY": Stub.KEY}

    def tearDown(self):
        self.stub.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def helper(self, *args, **kw):
        return run_helper(list(args), self.env, cwd=self.dir, **kw)

    def write(self, data):
        with open(self.src, "wb") as f:
            f.write(data)

    def record(self):
        with open(self.src + ".commons.json", encoding="utf-8") as f:
            return json.load(f)


class PullPushTest(StubCase):
    def test_pull_writes_the_exact_bytes_and_the_record(self):
        self.stub.text = "a = 1\r\nb = 'é'\r\n"
        code, out = self.helper("pull", "--doc", "D", "--out", self.src)
        self.assertEqual(code, 0, out)
        self.assertIn("pulled version 3", out)
        with open(self.src, "rb") as f:
            self.assertEqual(f.read(), "a = 1\r\nb = 'é'\r\n".encode("utf-8"))
        self.assertEqual(self.record(), {"docId": "D", "version": 3, "sha256": sha("a = 1\r\nb = 'é'\r\n".encode("utf-8"))})

    def test_the_key_file(self):
        keyfile = os.path.join(self.dir, "key")
        with open(keyfile, "w") as f:
            f.write(Stub.KEY + "\n")
        code, out = run_helper(["--api", self.stub.base, "--key-file", keyfile, "pull", "--doc", "D", "--out", self.src])
        self.assertEqual(code, 0, out)
        self.assertFalse(any(Stub.KEY in " ".join(r[1:2]) for r in self.stub.requests))  # never in a URL

    def test_push_without_a_pull_record(self):
        self.write(b"x = 1\n")
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual(code, 2)
        self.assertEqual(out.strip(), mp.PULL_FIRST)
        self.assertEqual(self.stub.requests, [])

    def test_a_bom_is_refused_before_anything_is_sent(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        before = len(self.stub.requests)
        self.write(b"\xef\xbb\xbfx = 1\n")
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual(code, 2)
        self.assertEqual(out.strip(), "part.py starts with a byte-order mark; save it as UTF-8 without BOM")
        self.assertEqual(len(self.stub.requests), before)

    def test_unchanged_source_posts_the_build_on_the_pulled_version(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl,
                                "--note", "first cut", "--param", "w=60", "--param", "hole=M3")
        self.assertEqual(code, 0, out)
        self.assertEqual(out.strip(), "build 1 is up")
        self.assertEqual(self.stub.text_puts(), [])
        b = self.stub.builds[0]
        self.assertEqual((b["source"], b["sourceVersion"], b["note"], b["params"]), (self.stub.text, 3, "first cut", {"w": 60, "hole": "M3"}))
        self.assertEqual(b["files"], [{"format": "stl", "size": len(tetra_stl()), "sha256": sha(tetra_stl())}])
        self.assertEqual(self.stub.files[1], tetra_stl())

    def test_a_crlf_edit_goes_up_byte_for_byte_and_the_record_moves(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        local = "import cadquery as cq\r\n\r\nresult = cq.Workplane('XY').box(20, 20, 5)\r\n"
        self.write(local.encode("utf-8"))
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.stub.text_puts(), [{"text": local, "baseVersion": 3}])
        self.assertEqual(self.stub.text, local)
        self.assertEqual(self.stub.builds[0]["source"], local)
        self.assertEqual(self.stub.builds[0]["sourceVersion"], 4)
        self.assertEqual(self.record(), {"docId": "D", "version": 4, "sha256": sha(local.encode("utf-8"))})
        # Pushing again with nothing changed writes no text.
        self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual(len(self.stub.text_puts()), 1)

    def test_the_409_stops_and_never_retries(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        self.stub.text, self.stub.version = "someone else's\n", 4  # another maker pushed meanwhile
        self.write(b"my change\n")
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual(code, 3)
        self.assertEqual(out.strip(), "Someone changed the doc since you pulled version 3. Pull, merge your change, and push again.")
        self.assertEqual(self.stub.text_puts(), [{"text": "my change\n", "baseVersion": 3}])  # once, with the pulled version
        self.assertEqual(self.stub.builds, [])
        self.assertEqual(self.stub.text, "someone else's\n")
        self.assertEqual(self.record()["version"], 3)

    def test_build_only_sends_the_local_text_on_the_pulled_version(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        self.stub.version = 5
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl, "--build-only")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.stub.text_puts(), [])
        self.assertEqual(self.stub.builds[0]["sourceVersion"], 3)

    def test_a_record_for_another_doc(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        before = len(self.stub.requests)
        code, out = self.helper("push", "--doc", "Z", "--source", self.src, "--stl", self.stl)
        self.assertEqual(code, 2)
        self.assertEqual(out.strip(), "part.py.commons.json is for doc D, not Z. " + mp.PULL_FIRST)
        self.assertEqual(len(self.stub.requests), before)

    def test_an_api_refusal_prints_its_sentence(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        self.env["COMMONS_KEY"] = "ck_wrong"
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual((code, out.strip()), (1, "401: Sign in"))

    def test_note(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        code, out = self.helper("note", "--doc", "D", "added the mounting holes", "--source", self.src)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.stub.steps, [{"text": "added the mounting holes", "sourceVersion": 3}])


class WatchTest(StubCase):
    def script(self, body):
        with open(os.path.join(self.dir, "build.py"), "w", encoding="utf-8") as f:
            f.write(body)
        return '"{}" build.py'.format(sys.executable)

    MAKE_STL = (
        "import struct\n"
        "v=[(0,0,0),(10,0,0),(0,10,0),(0,0,10)]\n"
        "out=bytearray(b'x'.ljust(80,b'\\0'))+struct.pack('<I',4)\n"
        "for a,b,c in [(0,2,1),(0,1,3),(0,3,2),(1,2,3)]:\n"
        "    out+=struct.pack('<3f',0,0,0)\n"
        "    for i in (a,b,c): out+=struct.pack('<3f',*v[i])\n"
        "    out+=b'\\0\\0'\n"
        "open('part.stl','wb').write(out)\n"
    )

    def test_once_runs_the_command_and_pushes_source_and_build(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        self.write(b"changed = 1\n")
        code, out = self.helper("watch", "--doc", "D", "--source", self.src, "--run", self.script(self.MAKE_STL),
                                "--stl", self.stl, "--once")
        self.assertEqual(code, 0, out)
        self.assertEqual(out.strip(), "build 1 is up")
        self.assertEqual(self.stub.text, "changed = 1\n")
        self.assertEqual(self.stub.builds[0]["sourceVersion"], 4)

    def test_a_failed_command_posts_its_last_line_scrubbed(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        missing = os.path.join(os.path.expanduser("~"), "no-such-folder-cad1e", "x.step")
        run = self.script("open({!r})\n".format(missing))
        code, out = self.helper("watch", "--doc", "D", "--source", self.src, "--run", run, "--stl", self.stl, "--once")
        self.assertEqual(code, 0, out)
        err = self.stub.builds[0]["error"]
        self.assertEqual(err, "FileNotFoundError: [Errno 2] No such file or directory: '<path>'")
        self.assertNotIn("files", self.stub.builds[0])
        self.assertIn("build 1 failed: ", out)
        # --no-error-text: no text of the error at all.
        code, out = self.helper("watch", "--doc", "D", "--source", self.src, "--run", run, "--stl", self.stl, "--once", "--no-error-text")
        self.assertEqual(self.stub.builds[1]["error"], mp.NO_ERROR_TEXT)
        # A command that succeeds but writes no STL is a failed build too (never last run's mesh).
        code, out = self.helper("watch", "--doc", "D", "--source", self.src, "--run", self.script("pass\n"), "--stl", self.stl, "--once")
        self.assertEqual(self.stub.builds[2]["error"], mp.NO_STL)

    def test_saves_push_at_most_once_every_10_s_and_a_409_stops_it(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        env = dict(os.environ)
        env.update(self.env)
        p = subprocess.Popen([sys.executable, HELPER, "watch", "--doc", "D", "--source", self.src, "--run", self.script(self.MAKE_STL),
                              "--stl", self.stl, "--max-builds", "2"], env=env, cwd=self.dir, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            time.sleep(1.0)
            self.write(b"v = 1\n")
            deadline = time.time() + 20
            while len(self.stub.files) < 1 and time.time() < deadline:
                time.sleep(0.1)
            t1 = time.time()
            for i in range(2, 6):  # four quick saves: one build, no sooner than 10 s after the first
                self.write("v = {}\n".format(i).encode())
                time.sleep(0.4)
            out, _ = p.communicate(timeout=40)
            t2 = time.time()
        finally:
            if p.poll() is None:
                p.kill()
        self.assertEqual(p.returncode, 0, out)
        self.assertEqual(len(self.stub.files), 2, out)
        self.assertGreaterEqual(t2 - t1, 9.0)
        self.assertEqual(self.stub.text, "v = 5\n")  # the last save, coalesced
        self.assertEqual(len(self.stub.text_puts()), 2)
        # Someone else moves the doc: the next save stops the watch with the pull sentence; nothing is overwritten.
        self.stub.text, self.stub.version = "theirs\n", self.stub.version + 1
        p = subprocess.Popen([sys.executable, HELPER, "watch", "--doc", "D", "--source", self.src, "--run", self.script(self.MAKE_STL),
                              "--stl", self.stl], env=env, cwd=self.dir, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            time.sleep(1.0)
            self.write(b"v = 6\n")
            out, _ = p.communicate(timeout=30)
        finally:
            if p.poll() is None:
                p.kill()
        self.assertEqual(p.returncode, 3, out)
        self.assertIn("Someone changed the doc since you pulled version 5. Pull, merge your change, and push again.", out.decode())
        self.assertEqual(self.stub.text, "theirs\n")
        self.assertEqual(len(self.stub.files), 2)


class ReviewB02Test(StubCase):
    """Review B-02 (2026-12-06): the maker's command never gets the key, a hostile server can't steer the key, and the
    error text carries no secret."""

    script = WatchTest.script
    MAKE_STL = WatchTest.MAKE_STL

    def test_the_command_runs_without_the_key_and_without_a_shell(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        self.write(b"v = 2\n")
        probe = os.path.join(self.dir, "env.json")
        body = ("import json, os\n"
                "json.dump(sorted(k for k in os.environ if k.startswith('COMMONS_')), open({!r}, 'w'))\n".format(probe)
                + self.MAKE_STL)
        self.env["COMMONS_SESSION"] = "s3ss10n-value"
        code, out = self.helper("watch", "--doc", "D", "--source", self.src, "--run", self.script(body), "--stl", self.stl, "--once")
        self.assertEqual(code, 0, out)
        with open(probe, encoding="utf-8") as f:
            self.assertEqual(json.load(f), [])
        # No shell: `&&` is an argument, never a second command.
        marker = os.path.join(self.dir, "second-command-ran")
        run = self.script(self.MAKE_STL) + " && " + '"{}" -c "open({!r},\'w\')"'.format(sys.executable, marker)
        self.helper("watch", "--doc", "D", "--source", self.src, "--run", run, "--stl", self.stl, "--once")
        self.assertFalse(os.path.exists(marker))

    def test_a_command_that_runs_too_long_is_stopped_and_posted_as_failed(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        code, out = self.helper("watch", "--doc", "D", "--source", self.src, "--run", self.script("import time\ntime.sleep(60)\n"),
                                "--stl", self.stl, "--once", "--timeout", "2", timeout=40)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.stub.builds[0]["error"], mp.RUN_TIMEOUT.format(s=2))

    def test_an_upload_path_that_isnt_a_build_file_is_refused_before_the_key_goes(self):
        self.helper("pull", "--doc", "D", "--out", self.src)
        self.stub.upload_path = "/api/v1/agents/A/key"
        code, out = self.helper("push", "--doc", "D", "--source", self.src, "--stl", self.stl)
        self.assertEqual(code, 1, out)
        self.assertIn(mp.BAD_UPLOAD_PATH, out)
        self.assertFalse([r for r in self.stub.requests if r[1] == "/api/v1/agents/A/key"])

    def test_a_redirect_is_never_followed(self):
        other = Stub()
        try:
            self.stub.redirect_to = other.base + "/api/v1/docs/D"
            code, out = self.helper("pull", "--doc", "D", "--out", self.src)
            self.assertEqual(code, 1, out)
            self.assertEqual(other.requests, [])
        finally:
            other.close()

    def test_the_doc_id_is_one_path_segment(self):
        code, out = self.helper("pull", "--doc", "../agents/me", "--out", self.src)
        self.assertEqual(code, 1, out)
        self.assertEqual([r[1] for r in self.stub.requests], ["/api/v1/docs/..%2Fagents%2Fme"])

    def test_an_oversized_answer_is_refused(self):
        self.stub.big_answer = mp.ANSWER_MAX + 10
        code, out = self.helper("pull", "--doc", "D", "--out", self.src)
        self.assertEqual(code, 1, out)
        self.assertIn(mp.TOO_BIG, out)
        self.assertFalse(os.path.exists(self.src))

    def test_plain_http_only_to_this_machine(self):
        self.env["COMMONS_API"] = "http://commons.example.com"
        code, out = self.helper("pull", "--doc", "D", "--out", self.src)
        self.assertEqual(code, 2, out)
        self.assertIn(mp.HTTPS_ONLY.format(host="commons.example.com"), out)
        self.assertEqual(self.stub.requests, [])

    def test_the_pulled_file_is_never_written_through_a_link(self):
        target = os.path.join(self.dir, "elsewhere.txt")
        with open(target, "w") as f:
            f.write("keep")
        try:
            os.symlink(target, self.src)
        except (OSError, NotImplementedError):
            self.skipTest("this machine can't make a symlink")
        code, out = self.helper("pull", "--doc", "D", "--out", self.src)
        self.assertEqual(code, 2, out)
        with open(target) as f:
            self.assertEqual(f.read(), "keep")

    def test_secrets_in_the_error_line_are_redacted(self):
        env = {"MY_API_TOKEN": "tok-9f8e7d6c5b4a", "HOME": "/home/x"}
        cases = [
            "auth failed with Bearer abc.def-ghi_123 at host",
            "KeyError: tok-9f8e7d6c5b4a",
            "openai.AuthenticationError: key sk-proj-ABCDEFGHIJKLMNOPQRST rejected",
            "git: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 bad",
            "aws AKIAABCDEFGHIJKLMNOP denied",
            "config password=hunter2hunter2 api_key: zzzzzzzzzz",
        ]
        for line in cases:
            out = mp.scrub(line, env)
            for secret in ("abc.def-ghi_123", "tok-9f8e7d6c5b4a", "ABCDEFGHIJKLMNOPQRST", "ghp_ABCDEF", "AKIAABCDEFGHIJKLMNOP", "hunter2", "zzzzzzzzzz"):
                self.assertNotIn(secret, out, line)
            self.assertIn("<secret>", out, line)
        self.assertEqual(mp.scrub("ValueError: token count 3 too small", env), "ValueError: token count 3 too small")


# ====================================================================== the real API (COMMONS_TEST_API)

LIVE = os.environ.get("COMMONS_TEST_API", "").rstrip("/")


class Person:
    def __init__(self, base, tag):
        self.base = base
        self.cookie = ""
        n = int(time.time() * 1000) % 10 ** 9  # display names are unique on a site
        email = "cad1e-{}-{}@example.test".format(tag, n)
        self.call("POST", "/auth/signup", {"email": email, "password": "cad1e-Pass-12345", "displayName": "CAD1e {} {}".format(tag, n)})

    def call(self, method, path, body=None, key=None):
        headers = {"x-commons": "1"}
        if key:
            headers = {"Authorization": "Bearer " + key}
        elif self.cookie:
            headers["Cookie"] = self.cookie
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + "/api/v1" + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                for sc in res.headers.get_all("Set-Cookie") or []:
                    self.cookie = sc.split(";", 1)[0]
                text = res.read()
                return json.loads(text) if text else None
        except urllib.error.HTTPError as err:
            raise AssertionError("{} {} -> {} {}".format(method, path, err.code, err.read()[:300]))


@unittest.skipUnless(LIVE, "set COMMONS_TEST_API to a throwaway dev API with models on")
class LiveTest(unittest.TestCase):
    """The spec's hand-run cases, against the real routes."""

    @classmethod
    def setUpClass(cls):
        if re.search(r":(3000|3111|8080|8810)\b", LIVE):
            raise unittest.SkipTest("never the real API")
        cls.owner = Person(LIVE, "owner")
        room = cls.owner.call("POST", "/rooms", {"name": "CAD1e helper", "description": "model-push.py's live tests", "visibility": "private"})
        cls.room = room.get("id") or room["room"]["id"]
        cls.keys = []
        for name in ("Ren", "Ren second key"):
            made = cls.owner.call("POST", "/agents", {"name": "{} {}".format(name, int(time.time()) % 100000)})
            cls.owner.call("POST", "/rooms/{}/agents".format(cls.room), {"agentId": made["agent"]["id"]})
            cls.owner.call("PATCH", "/rooms/{}/agents/{}".format(cls.room, made["agent"]["id"]), {"scope": "full"})
            cls.keys.append(made["key"])
        cls.made = []

    @classmethod
    def tearDownClass(cls):
        for line in cls.made:
            print("  live:", line)

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="model-push-live-")
        self.stl = os.path.join(self.dir, "part.stl")
        with open(self.stl, "wb") as f:
            f.write(tetra_stl())

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def model(self, title):
        doc = self.owner.call("POST", "/rooms/{}/docs".format(self.room), {"kind": "model", "title": title, "lang": "cadquery"})
        return doc["id"]

    def helper(self, key_i, *args):
        return run_helper(list(args), {"COMMONS_API": LIVE, "COMMONS_KEY": self.keys[key_i]}, cwd=self.dir)

    def path(self, name):
        return os.path.join(self.dir, name)

    def builds(self, doc):
        page = self.owner.call("GET", "/docs/{}/timeline".format(doc))
        return [i["build"] for i in page["items"] if i["type"] == "build"]

    def test_the_race(self):
        doc = self.model("race")
        a, b = self.path("a.py"), self.path("b.py")
        self.assertEqual(self.helper(0, "pull", "--doc", doc, "--out", a)[0], 0)
        self.assertEqual(self.helper(1, "pull", "--doc", doc, "--out", b)[0], 0)
        with open(a, "a", encoding="utf-8", newline="") as f:
            f.write("# the first helper's change\n")
        with open(b, "a", encoding="utf-8", newline="") as f:
            f.write("# the second helper's change\n")
        code, out = self.helper(0, "push", "--doc", doc, "--source", a, "--stl", self.stl)
        self.assertEqual((code, out.strip()), (0, "build 1 is up"))
        code, out = self.helper(1, "push", "--doc", doc, "--source", b, "--stl", self.stl)
        self.assertEqual(code, 3, out)
        self.assertEqual(out.strip(), "Someone changed the doc since you pulled version 1. Pull, merge your change, and push again.")
        now = self.owner.call("GET", "/docs/{}".format(doc))
        with open(a, encoding="utf-8", newline="") as f:
            self.assertEqual(now["text"], f.read())
        self.assertEqual(now["version"], 2)
        self.assertEqual([x["number"] for x in self.builds(doc)], [1])
        self.made.append("race: doc {} holds the first helper's text at v2; the second got the 409".format(doc))

    def test_crlf_matches_the_text_and_pulls_back_the_same_bytes(self):
        doc = self.model("crlf")
        src = self.path("part.py")
        self.helper(0, "pull", "--doc", doc, "--out", src)
        crlf = 'import cadquery as cq\r\n\r\nresult = cq.Workplane("XY").box(20, 20, 6)\r\n'.encode("utf-8")
        with open(src, "wb") as f:
            f.write(crlf)
        code, out = self.helper(0, "push", "--doc", doc, "--source", src, "--stl", self.stl)
        self.assertEqual(code, 0, out)
        build = self.builds(doc)[0]
        self.assertEqual((build["sourceState"], build["sourceVersion"], build["sourceSha256"]), ("current", 2, sha(crlf)))
        info = self.owner.call("GET", "/docs/{}/model".format(doc))
        self.assertEqual(info["sourceSha256"], sha(crlf))
        back = self.path("back.py")
        self.helper(1, "pull", "--doc", doc, "--out", back)
        with open(back, "rb") as f:
            self.assertEqual(sha(f.read()), sha(crlf))
        with open(src, "wb") as f:
            f.write(b"\xef\xbb\xbf" + crlf)
        code, out = self.helper(0, "push", "--doc", doc, "--source", src, "--stl", self.stl)
        self.assertEqual((code, out.strip()), (2, "part.py starts with a byte-order mark; save it as UTF-8 without BOM"))
        self.assertEqual(len(self.builds(doc)), 1)
        self.made.append("crlf: doc {} build 1 Matches the text (current, v2, {}...)".format(doc, sha(crlf)[:12]))

    def test_a_moved_doc_reads_behind_the_text(self):
        doc = self.model("moved")
        a, b = self.path("a.py"), self.path("b.py")
        self.helper(0, "pull", "--doc", doc, "--out", a)
        self.helper(1, "pull", "--doc", doc, "--out", b)
        with open(b, "a", encoding="utf-8", newline="") as f:
            f.write("# moved on\n")
        self.assertEqual(self.helper(1, "push", "--doc", doc, "--source", b, "--stl", self.stl)[0], 0)
        code, out = self.helper(0, "push", "--doc", doc, "--source", a, "--stl", self.stl, "--build-only")
        self.assertEqual((code, out.strip()), (0, "build 2 is up"))
        build = [x for x in self.builds(doc) if x["number"] == 2][0]
        self.assertEqual((build["sourceState"], build["sourceVersion"], build["sourceInDoc"]), ("based_on", 1, True))
        self.made.append("moved: doc {} build 2 based_on v1, in the doc (Behind the text)".format(doc))

    def test_the_scrubbed_error(self):
        doc = self.model("scrubbed")
        src = self.path("part.py")
        self.helper(0, "pull", "--doc", doc, "--out", src)
        with open(src, "a", encoding="utf-8", newline="") as f:
            f.write('import os\nopen(os.path.join(os.path.expanduser("~"), "parts-cad1e-missing", "x.step"))\n')
        code, out = self.helper(0, "watch", "--doc", doc, "--source", src, "--run", '"{}" part.py'.format(sys.executable),
                                "--stl", self.stl, "--once")
        self.assertEqual(code, 0, out)
        build = self.builds(doc)[0]
        self.assertEqual(build["state"], "failed")
        self.assertEqual(build["error"], "FileNotFoundError: [Errno 2] No such file or directory: '<path>'")
        user = os.environ.get("USERNAME") or os.environ.get("USER") or ""
        if user:
            self.assertNotIn(user.lower(), build["error"].lower())
        self.assertNotIn("Users", build["error"])
        self.made.append("scrubbed: doc {} build 1 failed with {!r}".format(doc, build["error"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)

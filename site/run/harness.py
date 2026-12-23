"""Run an unmodified Fieldwork command-line tool inside Pyodide.

Each tool is a single-file script, so it is compiled once and executed as __main__ with
the arguments the page shows. Three things a browser withholds from Python are supplied
here: hard links, sockets, and the FFmpeg programs. None of them changes what a tool
decides, and the page says when the last one is in use.
"""
import contextlib
import email.message
import io
import json
import os
import shutil
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request

import js

PROGRAM = {}
REAL = {"which": shutil.which, "run": subprocess.run, "popen": subprocess.Popen, "opener": urllib.request.build_opener}


def install(name, source):
    os.makedirs("/cli", exist_ok=True)
    with open("/cli/" + name + ".py", "w", encoding="utf-8", newline="") as handle:  # The tool reads itself for its own SHA-256.
        handle.write(source)
    PROGRAM[name] = compile(source, name + ".py", "exec")


def run(name, argv_json):
    namespace = {"__name__": "__main__", "__file__": "/cli/" + name + ".py"}
    out, err = io.StringIO(), io.StringIO()
    saved, sys.argv = sys.argv, [name, *json.loads(argv_json)]
    status, started = 0, time.perf_counter()
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            exec(PROGRAM[name], namespace)
    except SystemExit as leaving:
        status = leaving.code if isinstance(leaving.code, int) else 0 if leaving.code is None else 1
    except BaseException:  # Shown on the page as a failed run, never hidden.
        err.write(traceback.format_exc())
        status = 70
    finally:
        sys.argv = saved
    return json.dumps({"exit": status, "stdout": out.getvalue(), "stderr": err.getvalue(), "seconds": round(time.perf_counter() - started, 2)})


def link(source, target, follow_symlinks=True, **_):
    """The in-memory file system has no link call, but two of its names can share one file."""
    os.close(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    js.shareFile(os.path.abspath(source), os.path.abspath(target))


class Response:
    """The part of http.client.HTTPResponse that the tools read."""

    def __init__(self, status, headers, body):
        self.status, self.headers, self._body, self._offset = status, headers, body, 0

    def read(self, amount=None):
        end = len(self._body) if amount is None else min(len(self._body), self._offset + amount)
        chunk, self._offset = self._body[self._offset:end], end
        return chunk

    def close(self):
        self._body = b""


class XhrOpener:
    """A blocking XMLHttpRequest stands in for the sockets Python cannot open.

    Content-encoding and content-length are dropped because the browser has already
    decoded the body; passing them on would describe a response Python never saw.
    """

    def open(self, request, timeout=None):
        xhr = js.XMLHttpRequest.new()
        xhr.open(request.get_method(), request.full_url, False)
        xhr.overrideMimeType("text/plain; charset=x-user-defined")
        try:
            xhr.send(None)
        except Exception as failure:
            raise urllib.error.URLError("the browser was not allowed to read this address") from failure
        headers = email.message.Message()
        for line in (xhr.getAllResponseHeaders() or "").splitlines():
            name, separator, value = line.partition(":")
            if separator and name.strip().lower() not in {"content-encoding", "content-length"}:
                headers[name.strip()] = value.strip()
        body = bytes(ord(character) & 0xFF for character in xhr.responseText or "")
        if int(xhr.status) >= 400:
            raise urllib.error.HTTPError(request.full_url, int(xhr.status), xhr.statusText, headers, None)
        return Response(int(xhr.status), headers, body)


def media(command):
    """Run ffmpeg or ffprobe, compiled to WebAssembly, on the same files."""
    done = json.loads(js.runMedia(os.path.basename(str(command[0])), json.dumps([str(part) for part in command[1:]]), os.getcwd()))
    return done["code"], done["out"], done["err"]


def media_run(command, *args, **kwargs):
    if os.path.basename(str(command[0])) not in {"ffmpeg", "ffprobe"}:
        return REAL["run"](command, *args, **kwargs)
    code, out, err = media(command)
    return subprocess.CompletedProcess(command, code, out, err)


class MediaProcess:
    """Popen for one finished ffmpeg run: its messages are read afterwards."""

    def __init__(self, command, **_):
        self.args = command
        self.returncode, _, text = media(command)
        self.stderr = io.StringIO(text)
        self.stdout = None

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        return self.returncode

    def terminate(self):
        pass

    kill = terminate


def prepare(with_media=False):
    os.link = link
    urllib.request.build_opener = lambda *handlers: XhrOpener()
    shutil.which = (lambda name, *_, **__: "/media/" + name if name in {"ffmpeg", "ffprobe"} else REAL["which"](name)) if with_media else REAL["which"]
    subprocess.run = media_run if with_media else REAL["run"]
    subprocess.Popen = MediaProcess if with_media else REAL["popen"]

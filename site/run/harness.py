"""Run an unmodified Fieldwork command-line tool inside Pyodide.

Each tool is a single-file script, so it is compiled once and executed as __main__ with
the arguments the page shows. Two things a browser withholds from Python are supplied
here: hard links and sockets. Neither changes what a tool decides.
"""
import contextlib
import email.message
import io
import json
import os
import sys
import time
import traceback
import urllib.error
import urllib.request

import js

PROGRAM = {}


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


def prepare():
    os.link = link
    urllib.request.build_opener = lambda *handlers: XhrOpener()

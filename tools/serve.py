#!/usr/bin/env python3
"""Static development server with browser live reload for the Slop Ponteareas site.

Serves the repository as static files on PORT (default 8080), injects a small EventSource client into HTML
responses and broadcasts a reload whenever a file under the served root changes on disk. In Docker Compose the
repository is bind-mounted into the container, so edits made on the host refresh the browser.

Requires only the Python 3 standard library.

usage: python3 tools/serve.py [--root DIR] [--host ADDRESS] [--port PORT] [--no-live-reload]
"""

import argparse
import functools
import os
import signal
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

EXCLUDED_DIRS = {'.git', 'node_modules', '__pycache__', '.venv', 'venv'}
LIVE_RELOAD_PATH = '/__live_reload'
LIVE_RELOAD_SCRIPT = b"""
<script>
(() => {
  if (!window.EventSource) return;
  const source = new EventSource('%s');
  source.onmessage = (event) => {
    if (event.data === 'reload') location.reload();
  };
})();
</script>
""" % LIVE_RELOAD_PATH.encode('ascii')


class ReloadState:
    """Tracks file metadata under root and wakes SSE handlers when anything changes."""

    def __init__(self, root):
        self.root = root
        self.condition = threading.Condition()
        self.version = 0
        self.snapshot = self.scan()

    def scan(self):
        snapshot = {}
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = sorted(d for d in dirnames if d not in EXCLUDED_DIRS)
            for filename in filenames:
                path = os.path.join(dirpath, filename)
                try:
                    st = os.stat(path)
                except OSError:
                    continue
                snapshot[os.path.relpath(path, self.root)] = (st.st_mtime_ns, st.st_size)
        return snapshot

    def watch(self, interval):
        while True:
            time.sleep(interval)
            try:
                current = self.scan()
            except OSError:
                continue
            if current == self.snapshot:
                continue
            self.snapshot = current
            with self.condition:
                self.version += 1
                self.condition.notify_all()


class DevHandler(SimpleHTTPRequestHandler):
    # Keep the generated loaders' .gz assets as bytes, without adding Content-Encoding.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.html': 'text/html; charset=utf-8',
        '.htm': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.gz': 'application/gzip',
        '.bin': 'application/octet-stream',
    }

    def __init__(self, *args, **kwargs):
        self._cache_control_sent = False
        super().__init__(*args, **kwargs)

    def send_header(self, keyword, value):
        if keyword.lower() == 'cache-control':
            self._cache_control_sent = True
        super().send_header(keyword, value)

    def end_headers(self):
        if not self._cache_control_sent:
            # Development server: always give the browser the latest files.
            self.send_header('Cache-Control', 'no-store, max-age=0')
        super().end_headers()

    def _serve_html(self, path):
        try:
            with open(path, 'rb') as handle:
                data = handle.read()
        except OSError:
            self.send_error(404, 'File not found')
            return
        if self.server.live_reload:
            data = inject_live_reload(data)
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store, max-age=0')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _serve_live_reload(self):
        state = self.server.reload_state
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'keep-alive')
        self.send_header('X-Accel-Buffering', 'no')
        self.end_headers()
        try:
            self.wfile.write(b'retry: 1000\n\n')
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            return
        last = state.version
        deadline = time.monotonic() + 15
        while True:
            with state.condition:
                while state.version == last:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    state.condition.wait(remaining)
                if state.version != last:
                    last = state.version
                    payload = b'data: reload\n\n'
                else:
                    payload = b': keepalive\n\n'
            try:
                self.wfile.write(payload)
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                return
            deadline = time.monotonic() + 15

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == LIVE_RELOAD_PATH and self.server.live_reload:
            self._serve_live_reload()
            return
        fs_path = self.translate_path(self.path)
        if os.path.isdir(fs_path):
            fs_path = os.path.join(fs_path, 'index.html')
        if os.path.isfile(fs_path) and fs_path.lower().endswith(('.html', '.htm')):
            self._serve_html(fs_path)
            return
        super().do_GET()


class DevServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def inject_live_reload(html):
    marker = b'</body>'
    index = html.lower().rfind(marker)
    if index == -1:
        return html + LIVE_RELOAD_SCRIPT
    return html[:index] + LIVE_RELOAD_SCRIPT + html[index:]


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Serve the static site with live reload on file changes.')
    parser.add_argument('--root', default=os.getcwd(), help='directory to serve (default: current directory)')
    parser.add_argument('--host', default=os.environ.get('HOST', '0.0.0.0'), help='address to bind (default: 0.0.0.0)')
    parser.add_argument('--port', type=int, default=int(os.environ.get('PORT', '8080')), help='port to bind (default: 8080)')
    parser.add_argument('--no-live-reload', action='store_true', help='disable HTML injection and the watch thread')
    parser.add_argument('--poll-interval', type=float, default=0.4, help='seconds between filesystem scans')
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    root = os.path.abspath(os.path.expanduser(args.root))
    if not os.path.isdir(root):
        print(f'serve.py: served root does not exist: {root}', file=sys.stderr)
        return 2
    live_reload = not args.no_live_reload
    server = DevServer((args.host, args.port), functools.partial(DevHandler, directory=root))
    server.live_reload = live_reload
    if live_reload:
        server.reload_state = ReloadState(root)
        watcher = threading.Thread(target=server.reload_state.watch, args=(args.poll_interval,), daemon=True)
        watcher.start()
    else:
        server.reload_state = None

    def shutdown(_signum=None, _frame=None):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    print(f'[serve] http://localhost:{args.port}/ serving {root}'
          + (' (live reload on)' if live_reload else ''), flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

"""Local-test, Wi-Fi-only gateway to the existing loopback GPU service."""
import argparse
import json
import urllib.request
import urllib.error
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def create_handler(host, port):

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(ROOT / 'mobile/web'), **kwargs)

        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            super().end_headers()

        def authorized(self):
            if self.headers.get('Host') != f'{host}:{port}':
                self.send_error(403)
                return False
            if self.headers.get('Origin') not in (None, f'http://{host}:{port}'):
                self.send_error(403)
                return False
            return True

        def proxy(self, body=None):
            req = urllib.request.Request('http://127.0.0.1:4174'+self.path, data=body,
                                         headers={'Content-Type': 'image/png'})
            try:
                with urllib.request.urlopen(req, timeout=120) as result:
                    payload = result.read()
                    self.send_response(result.status)
                    self.send_header('Content-Type', result.headers.get('Content-Type', 'application/octet-stream'))
                    self.send_header('Content-Length', str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
            except urllib.error.HTTPError as error:
                self.send_error(error.code, 'The detector could not process this photo')
            except (OSError, urllib.error.URLError):
                self.send_error(503, 'Start the floor model server on your laptop')

        def do_GET(self):
            if not self.authorized(): return
            if self.path == '/api/floor-health': self.proxy()
            else: super().do_GET()

        def do_HEAD(self):
            if self.authorized(): super().do_HEAD()

        def do_POST(self):
            if not self.authorized(): return
            if self.path != '/api/floor-mask':
                self.send_error(404)
                return
            try: length = int(self.headers.get('Content-Length', '0'))
            except ValueError: length = 0
            if not 0 < length <= 8*1024*1024:
                self.send_error(413)
                return
            self.proxy(self.rfile.read(length))

    return Handler


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', required=True, help='Laptop Wi-Fi IPv4 address')
    parser.add_argument('--port', type=int, default=4175)
    args = parser.parse_args()
    import ipaddress
    if not ipaddress.ip_address(args.host).is_private:
        parser.error('Use a private Wi-Fi address, not a public address')
    info = {'url': f'http://{args.host}:{args.port}'}
    (ROOT/'work/mobile-connection.json').write_text(json.dumps(info))
    print(f"Laptop server: {info['url']} (local testing; no pairing code)", flush=True)
    ThreadingHTTPServer((args.host, args.port), create_handler(args.host, args.port)).serve_forever()

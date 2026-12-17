"""Token-protected, model-only endpoint for an outbound testing tunnel."""
import hmac
import json
import secrets
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from mobile_gateway import create_handler

ROOT = Path(__file__).resolve().parent.parent
SECRET_FILE = ROOT / 'work/remote-model-secret.json'
SECRET_FILE.parent.mkdir(exist_ok=True)
try:
    with SECRET_FILE.open('x', encoding='utf-8') as file:
        json.dump({'token': secrets.token_urlsafe(32)}, file)
except FileExistsError:
    pass
TOKEN = json.loads(SECRET_FILE.read_text(encoding='utf-8'))['token']
UPLOADS = threading.BoundedSemaphore(2)

class Handler(create_handler('127.0.0.1', 4177)):
    def authorized(self):
        if not hmac.compare_digest(self.headers.get('Authorization', '').encode('utf-8'), ('Bearer ' + TOKEN).encode('utf-8')):
            self.send_error(401)
            return False
        return True

    def do_GET(self):
        if not self.authorized(): return
        if self.path != '/api/floor-health':
            self.send_error(404)
            return
        self.proxy()

    def do_HEAD(self):
        self.send_error(405)

    def do_POST(self):
        if not self.authorized(): return
        if self.path != '/api/floor-mask':
            self.send_error(404)
            return
        if self.headers.get('Transfer-Encoding') or self.headers.get('Content-Type') != 'image/png':
            self.send_error(400)
            return
        try: length = int(self.headers.get('Content-Length', '0'))
        except ValueError: length = 0
        if not 0 < length <= 8*1024*1024:
            self.send_error(413)
            return
        if not UPLOADS.acquire(blocking=False):
            self.send_error(503, 'Detector busy; try again shortly')
            return
        try:
            self.connection.settimeout(20)
            body = self.rfile.read(length)
            if len(body) != length:
                self.send_error(400)
                return
            self.connection.settimeout(120)
            self.proxy(body)
        except (TimeoutError, ConnectionError):
            self.close_connection = True
        finally:
            UPLOADS.release()

    def setup(self):
        super().setup()
        self.connection.settimeout(20)

if __name__ == '__main__':
    print('Protected model gateway ready on loopback port 4177', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 4177), Handler).serve_forever()

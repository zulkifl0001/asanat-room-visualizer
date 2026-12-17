"""Local Floor Studio with OneFormer inference. Binds to loopback only."""
import io
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.environ['HF_HOME'] = str(ROOT / 'work/hf-cache')
os.environ['HF_HUB_OFFLINE'] = '1'

import numpy as np
from PIL import Image, UnidentifiedImageError
import torch
from transformers import OneFormerProcessor, OneFormerForUniversalSegmentation
from refine_edges import refine_edges

MODEL = Path(os.environ.get('FLOOR_MODEL_PATH', ROOT / 'work/premium-models/oneformer_ade20k_swin_large'))
DEVICE = 'cuda' if torch.cuda.is_available() else 'cpu'
LOCK = threading.Lock()
torch.set_num_threads(4)
processor = OneFormerProcessor.from_pretrained(MODEL, local_files_only=True)
model = OneFormerForUniversalSegmentation.from_pretrained(
    MODEL, local_files_only=True, use_safetensors=False, weights_only=True
).to(DEVICE).eval()
floor_id = next(int(k) for k, value in model.config.id2label.items() if value.strip() == 'floor')
window_id = next(int(k) for k, value in model.config.id2label.items() if value.strip() == 'window')
object_ids = [int(k) for k, value in model.config.id2label.items() if value.strip() in
              ['wall', 'ceiling', 'window', 'rug', 'sofa', 'chair', 'table', 'armchair',
               'plant', 'door', 'person', 'bed', 'cabinet', 'wardrobe, closet, press']]


def infer(image):
    inputs = processor(images=image, task_inputs=['semantic'], return_tensors='pt').to(DEVICE)
    with torch.inference_mode():
        output = model(**inputs)
    return processor.post_process_semantic_segmentation(output, target_sizes=[image.size[::-1]])[0].cpu().numpy()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / 'dist'), **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_GET(self):
        if self.path == '/api/floor-health':
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'model': 'OneFormer', 'device': DEVICE}).encode())
        else:
            super().do_GET()

    def do_POST(self):
        if self.headers.get('Host') not in ('127.0.0.1:4174', 'localhost:4174'):
            self.send_error(403)
            return
        if self.path != '/api/floor-mask':
            self.send_error(404)
            return
        # Same-origin browser uploads only; no cross-origin or network exposure.
        if self.headers.get('Origin') not in (None, 'http://' + self.headers.get('Host', '')):
            self.send_error(403)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 8 * 1024 * 1024:
                self.send_error(413)
                return
            content = self.rfile.read(length)
            image = Image.open(io.BytesIO(content))
            if image.width > 1000 or image.height > 1000:
                self.send_error(422, 'Image must fit within 1000 pixels')
                return
            image = image.convert('RGB')
        except (ValueError, UnidentifiedImageError, OSError):
            self.send_error(400, 'Invalid image')
            return
        if not LOCK.acquire(blocking=False):
            self.send_error(503, 'Detector busy; try again shortly')
            return
        try:
            labels = infer(image)
            floor, excluded = refine_edges(image, labels, infer, floor_id, window_id)
            objects = np.isin(labels, object_ids).astype(np.uint8) * 255
            objects[floor > 127] = 0
            objects[excluded & (labels == floor_id)] = 255
            payload = floor.tobytes() + objects.tobytes()
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except Exception:
            self.send_error(500, 'Floor detection failed; please try again')
        finally:
            LOCK.release()


if __name__ == '__main__':
    print(f'Floor Studio ready at http://127.0.0.1:4174 ({DEVICE})', flush=True)
    ThreadingHTTPServer(('127.0.0.1', 4174), Handler).serve_forever()

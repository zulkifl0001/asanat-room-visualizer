"""Close-up semantic votes; full-room windows remain protected."""
import numpy as np
from scipy import ndimage as ndi


def refine_edges(image, base, infer, floor_id, window_id):
    w, h = image.size
    floor = base == floor_id
    ys, _ = np.where(floor)
    if not len(ys):
        return floor.astype(np.uint8), np.zeros_like(floor)
    top = max(0, int(ys.min()) - round(h * .09))
    top = max(0, h - max(round(h * .4), h - top))
    cw = round(w * .68)
    score = np.zeros((h, w), np.float32)
    weights = np.zeros_like(score)
    for x0, y0, x1, y1 in [(0, top, cw, h), (w-cw, top, w, h)]:
        labels = infer(image.crop((x0, y0, x1, y1)))
        yy, xx = np.indices(labels.shape)
        weight = np.ones(labels.shape, np.float32)
        if x0: weight *= np.minimum(1, xx / 40)
        if x1 < w: weight *= np.minimum(1, (x1-x0-1-xx) / 40)
        if y0: weight *= np.minimum(1, yy / 30)
        score[y0:y1, x0:x1] += weight * (labels == floor_id)
        weights[y0:y1, x0:x1] += weight
    votes = score / np.maximum(weights, 1e-6)
    band = ndi.distance_transform_edt(~floor) < 14
    result = floor.copy()
    result[(weights > .4) & band & (votes > .7)] = True
    result[(weights > .4) & (votes < .25)] = False
    result[base == window_id] = False
    # Subpixel antialiasing, not broad feathering that exposes the old floor.
    alpha = ndi.gaussian_filter(result.astype(np.float32), sigma=.45)
    alpha[base == window_id] = 0
    return np.round(alpha * 255).astype(np.uint8), ~result

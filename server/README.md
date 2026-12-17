# OneFormer local app

Run `server/start-floor-studio.ps1`, then open http://127.0.0.1:4174.

Uses the existing isolated Python environment and downloaded model under `work/`. Photos are processed in memory on this computer and are not saved by the server. The server binds only to loopback and is intended for a single local user. Keep the process running while using the app.

The frontend checks the same-origin `/api/floor-health` endpoint. When OneFormer is available, uploads use `/api/floor-mask`. The binary response is one byte per floor-mask pixel followed by one byte per protected-object pixel, at the uploaded image dimensions. Inputs fit within 1000 × 1000 pixels. Failures preserve existing edits and show an error; there is no silent downgrade after selecting the quality detector.

On static Sites hosting, the GPU endpoint is absent and the existing browser detector remains active. Online OneFormer support requires a separately hosted inference service, authentication, rate limiting and a same-origin proxy. This local HTTP server must not be exposed as a production public service.

The model now inspects two overlapping close-ups of the floor after the full-room pass. Close-up votes can recover nearby missed floor and remove finer furniture; full-room window exclusions remain protected. A subpixel transition softens hard mask stair steps. This improves coverage but can still miss floor behind furniture or include thin object parts. SAM2 refinement is deliberately omitted because it regressed on dark tiles in the trial.

The renderer uses continuous plane projection, full-resolution mipmapped textures and mask-normalized broad illumination, with limited contact-shadow detail near edges. Perspective remains an estimate, not calibrated camera geometry.

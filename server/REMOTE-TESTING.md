# Laptop-backed website testing

The published Sites Worker serves the website and proxies exactly two same-origin model routes to the laptop. Sites retains its existing owner-only access. `FLOOR_API_URL` is the Cloudflare quick-tunnel origin; `FLOOR_API_TOKEN` is a secret runtime binding. The browser never receives that token.

Run the GPU server on loopback 4174, `server/remote_gateway.py` on loopback 4177, and Cloudflare's official `cloudflared tunnel --url http://127.0.0.1:4177 --no-autoupdate`. The model gateway requires the random bearer token in ignored `work/remote-model-secret.json`. Never tunnel the code-free mobile LAN gateway on 4175.

The user explicitly approved Cloudflare photo transit for this testing connection. The model processes uploads in memory; the app does not persist them. The laptop must remain awake with all three processes running. Quick tunnels have temporary URLs: after restarting Cloudflare, update `FLOOR_API_URL` in Sites and redeploy the saved version to apply it. No router forwarding or firewall changes are required.

For regular testing use a stable authenticated endpoint or named tunnel; this temporary setup is not a production availability guarantee. Website detection reports that the laptop is offline rather than silently reverting to the older browser model. Manual correction tools remain usable.

Validation: anonymous tunnel health returns 401; authenticated health returns OneFormer/CUDA; a sample-room mask request through HTTPS returned the expected two-channel mask payload. Node tests cover proxy method/origin restrictions, payload size, secret forwarding and static files. iOS export compiles the native app; camera, sharing and native gestures still require a physical iPhone check.

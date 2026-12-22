# ufo-vision

Object tracking for deadchat's UFO files pipeline.

**It runs in the cluster** (Deployment and Service `ufo-vision` in `deploy/k8s/deadchat.yaml`,
image built from `deploy/docker/ufo-vision.Dockerfile`), reading the same read-only UFO volume as
the worker. Nothing to install. The Windows steps below are only for running it on the GPU box
instead (then set `UFO_TRACKER_URL` to `http://192.168.0.106:8791`). The pipeline worker sends it the
path of a video on the UFO data share; it returns each moving or standing-out object's path, with
camera motion removed, so paths from panning or gimbal-locked cameras can be compared.

Classical computer vision (OpenCV): optical-flow camera-motion estimation, motion and blob
detection, nearest-neighbour tracking. No model weights and almost no GPU time, so it doesn't
compete with Ollama, LM Studio or ComfyUI.

## Optional: run it on the Windows GPU box instead

1. Share the UFO data folder from the Ubuntu node (192.168.0.8) over SMB, read-only, e.g. as
   `\\192.168.0.8\ufo-files` (Samba: a `[ufo-files]` share with `read only = yes` pointing at the
   folder the k8s volume uses, `/home/Media/Projects/UFO`).
2. Copy this folder to `C:\Users\defie\ufo-vision` and run `run-ufo-vision.cmd`. Set
   `UFO_SHARE_ROOT` first if the share is somewhere else (a mapped drive like `Z:\` works too).
3. Allow inbound TCP 8791 on the private network in Windows Firewall.
4. Check: `curl http://192.168.0.106:8791/health` should show `"ok": true` and the share root.
5. In deadchat, `UFO_TRACKER_URL` is `http://192.168.0.106:8791` (set in `deploy/k8s/ufo.yaml`).

## API

```
GET  /health
POST /track   {"path": "videos/flir-01.mp4"}
  -> {width, height, fps, stabilized, frames,
      tracks: [{id, points: [{t, x, y}], area, frames}]}   longest tracks first
```

Settings (environment): `TRACK_MAX_FPS` (15), `TRACK_MAX_WIDTH` (960), `TRACK_MAX_SECONDS` (900),
`TRACK_MIN_POINTS` (8).

## Limits

- Busy, textured backgrounds (clouds, foliage, sea) produce short false tracks. The pipeline
  compares the longest tracks, which are almost always the object the camera follows.
- Points are in the first frame's coordinates. Very long pans drift; the comparison features
  (speed, steadiness, turns, hovering) are scale-free and tolerate it.
- Tested on synthetic footage (static camera; panning camera with a gimbal-locked target, which
  correctly comes out moving against the scene). Real FLIR/IR footage should be checked by eye in
  the UFO Files tab before relying on comparisons.

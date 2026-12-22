# UFO object tracker (deploy/gpu-box/ufo-vision), run in the cluster next to the UFO worker.
# Classical OpenCV, CPU only. Published as ghcr.io/<owner>/deadchat-backend:vision-<sha> so it
# shares the backend package's (public) visibility; see .github/workflows/build.yml.
FROM python:3.13-slim

# Pick up Debian security fixes released since the base image was built.
RUN apt-get update && apt-get -y upgrade && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY deploy/gpu-box/ufo-vision/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY deploy/gpu-box/ufo-vision/server.py .

# Runs as root like the other deadchat pods, so it can read the media folder whatever its
# permissions; the volume is mounted read-only.
ENV UFO_SHARE_ROOT=/ufo-data PYTHONUNBUFFERED=1
EXPOSE 8791
CMD ["python", "-m", "uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8791"]

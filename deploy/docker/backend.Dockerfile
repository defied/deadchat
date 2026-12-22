FROM node:26-alpine

WORKDIR /app

RUN mkdir -p /data/uploads

# Pick up Alpine security fixes released since the base image was built.
RUN apk upgrade --no-cache

# Build tools for native modules (better-sqlite3); removed again below.
RUN apk add --no-cache python3 && apk add --no-cache --virtual .build-deps make g++

# Shot examples: ffmpeg samples frames from video examples; yt-dlp fetches
# clips from video pages (YouTube, Vimeo…) pasted as links.
RUN apk add --no-cache ffmpeg yt-dlp

# UFO files: poppler renders scanned PDF pages and reads PDFs' text layers.
RUN apk add --no-cache poppler-utils

COPY backend/package.json backend/package-lock.json* ./
RUN npm install

COPY backend/ .
RUN npm run build && cp -r src/db/migrations dist/db/migrations

# Rebuild better-sqlite3 from source for the target platform
RUN cd node_modules/better-sqlite3 && npx --yes node-gyp rebuild 2>&1

RUN npm prune --omit=dev && npm cache clean --force && apk del .build-deps

EXPOSE 3000

ENV NODE_ENV=production
ENV DB_PATH=/data/deadchat.db
ENV UPLOAD_DIR=/data/uploads
ENV MEDIA_DIR=/data/media

CMD ["node", "dist/index.js"]

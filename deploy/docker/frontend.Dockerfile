# Stage 1: Build the frontend
# Node 20 is end-of-life (April 2026) and no longer gets security fixes.
FROM node:26-alpine AS build

WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ .
RUN npm run build

# Stage 2: Serve with nginx
FROM nginx:alpine

# Pick up Alpine security fixes released since the base image was built.
RUN apk upgrade --no-cache

COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/docker/nginx.conf /etc/nginx/nginx.conf

EXPOSE 80 8080

CMD ["nginx", "-g", "daemon off;"]

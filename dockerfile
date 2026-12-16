# Linux container - small, portable, no OS-version matching needed (unlike
# Windows containers). Runs identically on your PC and the server, as long as
# the server's Docker engine is running in Linux-container mode (via WSL2).
FROM node:24-alpine

WORKDIR /app
# npm ci installs exactly the versions in package-lock.json
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js .
COPY public ./public
COPY views ./views

# Run as a normal user instead of root. Mount a volume on /app/logs to keep the
# activity log when the container is replaced.
RUN mkdir logs && chown node:node logs
USER node

EXPOSE 8888

CMD ["node", "server.js"]

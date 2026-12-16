# Linux container - small, portable, no OS-version matching needed (unlike
# Windows containers). Runs identically on your PC and the server, as long as
# the server's Docker engine is running in Linux-container mode (via WSL2).
FROM node:20-alpine

WORKDIR /app
COPY package.json .
RUN npm install --omit=dev

COPY server.js .
COPY public ./public
COPY views ./views

EXPOSE 8888

CMD ["node", "server.js"]
FROM node:20-alpine

WORKDIR /app

COPY dashboard/package*.json ./
RUN npm install

COPY dashboard/ ./
COPY quick-edge.js ./
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY state/ ./state/

EXPOSE 10000

CMD ["node", "server.js"]

FROM node:20-alpine

WORKDIR /app

COPY dashboard/package*.json ./
RUN npm install

COPY dashboard/ ./
COPY src/ ./src/
COPY scripts/ ./scripts/

EXPOSE 10000

CMD ["node", "server.js"]

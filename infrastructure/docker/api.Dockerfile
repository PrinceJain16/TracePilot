FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY apps/api ./apps/api
COPY demo/fixtures ./demo/fixtures
ENV HOST=0.0.0.0 PORT=3001
EXPOSE 3001
CMD ["node","--import","tsx","apps/api/src/server.ts"]

FROM node:20-alpine

WORKDIR /app

ENV NODE_ENV=production \
    TZ=Asia/Shanghai

COPY package.json ./
RUN npm install --registry=https://registry.npmmirror.com --omit=dev --no-audit --no-fund

COPY . .

EXPOSE 80
CMD ["node", "server.js"]

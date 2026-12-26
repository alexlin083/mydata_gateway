FROM node:22.23.4-bookworm-slim
WORKDIR /app
# --chown：來源檔案可能只有擁有者可讀，容器以 node 帳號執行，因此把檔案交給 node，避免啟動時沒有權限
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force && mkdir -p storage && chown node:node storage
COPY --chown=node:node src ./src
COPY --chown=node:node data ./data
COPY --chown=node:node public ./public
# 部署版本資訊：由 deploy/hd build 傳入，供啟動日誌與頁尾顯示；沒有傳入時為本機開發版
ARG GIT_TAG=""
ARG GIT_COMMIT=""
ARG GIT_BRANCH=""
LABEL GIT_TAG="${GIT_TAG}" GIT_COMMIT="${GIT_COMMIT}" GIT_BRANCH="${GIT_BRANCH}"
ENV APP_VERSION="${GIT_TAG}" APP_COMMIT="${GIT_COMMIT}"
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]

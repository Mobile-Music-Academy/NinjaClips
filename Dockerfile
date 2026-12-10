FROM node:24-bookworm-slim
WORKDIR /srv/ninjaclips
COPY api/package.json api/package-lock.json ./api/
RUN npm --prefix api ci --omit=dev --no-audit --no-fund
COPY api/server.mjs ./api/
COPY avatar-studio.mjs ./
ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "api/server.mjs"]

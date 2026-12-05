FROM node:22-alpine
RUN apk add --no-cache ffmpeg
COPY server.mjs /opt/studio-audio/server.mjs
USER node
ENV NODE_ENV=production
CMD ["node", "/opt/studio-audio/server.mjs"]


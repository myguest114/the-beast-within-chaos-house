FROM node:22-alpine
RUN apk add --no-cache curl unzip
WORKDIR /tmp/source
RUN curl -fL 'https://d2ol7oe51mr4n9.cloudfront.net/user_3O9BWmE5iYjl003oGFaFFvGDLJE/a45f0d31-ef95-4a01-941b-ef7c21e8c29e.zip' -o game.zip \
 && unzip -q game.zip
WORKDIR /app
RUN cp -R /tmp/source/app/standalone /app/standalone \
 && mkdir -p /app/standalone/src \
 && cp /tmp/source/app/src/logic.js /app/standalone/src/logic.js \
 && cp -R /tmp/source/app/public /app/public
COPY app/public/index.html /app/public/index.html
COPY app/public/client.js /app/public/client.js\nCOPY app/public/3d.js /app/public/3d.js
COPY app/standalone/server.mjs /app/standalone/server.mjs
WORKDIR /app/standalone
RUN npm install --omit=dev
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "start"]

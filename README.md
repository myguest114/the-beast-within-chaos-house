# The Beast Within: Chaos House

Standalone browser multiplayer horror game.

## Deploy on Render
This repository includes a Docker build and a Render Blueprint. In Render, create a new Blueprint instance from this repository and apply `render.yaml`.

The Docker build retrieves the prepared standalone source archive, installs the WebSocket dependency, and starts the Node server.

## Local development
Node.js 20 or newer is required. The standalone server uses the `ws` package.

## Notes
- Two-player rooms and WebSocket heartbeats are supported.
- Room state is held in memory, so a server restart clears active rooms.
- Render's free web service may sleep while idle.

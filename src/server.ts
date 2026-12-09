import { createServer } from "node:http";
import { createApp } from "./app.js";

const host = "127.0.0.1";
const port = 3000;
const server = createServer(createApp());

server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`HTTP server listening on http://${host}:${port} (PID ${process.pid})`);
});

import { createServer } from "node:http";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";

const host = "127.0.0.1";
const port = Number(process.env.PORT ?? 3006);
const database = openDatabase();
const server = createServer(createApp(database));

database.on("error", (error) => console.error(error.message));

server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`HTTP server listening on http://${host}:${port} (PID ${process.pid})`);
});

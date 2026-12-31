import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const publicFiles = new Map([
  ["/", ["web/index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["web/style.css", "text/css; charset=utf-8"]],
  ["/app.mjs", ["web/app.mjs", "text/javascript; charset=utf-8"]],
  ["/src/replay.mjs", ["src/replay.mjs", "text/javascript; charset=utf-8"]],
  ["/src/scenarios.mjs", ["src/scenarios.mjs", "text/javascript; charset=utf-8"]]
]);
const port = Number(process.env.ROVER_TRACE_PORT ?? 4173);
const server = createServer(async (request, response) => {
  const file = publicFiles.get(request.url.split("?")[0]);
  if (!file || request.method !== "GET") {
    response.writeHead(file ? 405 : 404, file ? { Allow: "GET" } : {});
    response.end();
    return;
  }
  try {
    const contents = await readFile(new URL(file[0], import.meta.url));
    response.writeHead(200, { "Content-Type": file[1], "X-Content-Type-Options": "nosniff" });
    response.end(contents);
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log("RoverTrace: http://127.0.0.1:" + server.address().port);
});

const { createInterface } = require("node:readline");

const input = createInterface({ input: process.stdin });
let page = 0;

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

input.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    respond(message.id, { protocolVersion: "2024-11-05" });
  } else if (message.method === "tools/list") {
    page += 1;
    respond(message.id, { tools: [{ name: "tool_" + page }], nextCursor: String(page) });
  }
});

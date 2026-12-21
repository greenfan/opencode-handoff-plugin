"use strict";

const config = require("./config.cjs");
const { createAdapter } = require("./server.cjs");

(async () => {
  const settings = config();
  const server = await createAdapter(settings);
  server.on("error", (error) => {
    console.error("Handoff adapter:", error.message);
    process.exitCode = 1;
  });
  server.listen(settings.port, settings.host, () => {
    console.log(`Handoff adapter listening on ${settings.host}:${settings.port}`);
  });
})().catch((error) => {
  console.error("Handoff adapter:", error.message);
  process.exitCode = 1;
});

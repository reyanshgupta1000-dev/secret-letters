import { start, setOwner } from "./server.js";
await setOwner("owner@example.com", "0000");
await start(3000);
console.log("Open http://127.0.0.1:3000  (test database, emptied when you stop). Press Ctrl+C to stop.");

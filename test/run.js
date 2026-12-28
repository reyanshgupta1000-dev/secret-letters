import { setOwner } from "./server.js";
import rules from "./rules.js";
import browser from "./browser.js";
await setOwner("owner@example.com", "4455");
const failed = await Promise.all([rules(console.log), browser(console.log)]);
process.exit(failed.some(Boolean) ? 1 : 0);

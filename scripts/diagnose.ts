import { start } from "./checkout.ts";
import { diagnose } from "../packages/agents/ux/index.ts";
const app = await start(process.argv[2]);
try {
  console.log(
    JSON.stringify(await diagnose(app.browser, app.journey), null, 2),
  );
} finally {
  await app.close();
}

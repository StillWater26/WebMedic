process.env.WEBMEDIC_MODE = "fixture";
delete process.env.WEBMEDIC_PUBLISH_TOKEN;
const { api } = await import("../../api/src/index.ts");
const { openStore, root, pin } = await import("./config.ts");
const db = openStore();
api(db, async () => {
  const { project, baseSha } = await pin();
  return db.enqueue(project, baseSha, root, "fixture");
}).listen(3001, "127.0.0.1", () =>
  console.log("Fixture API http://127.0.0.1:3001"),
);
await import("./index.ts");

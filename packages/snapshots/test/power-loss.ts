import { Snapshots } from "../src/index.ts";

const [root = "", dataDir = "", gitPath = "", before = "", after = ""] = process.argv.slice(2);
const snapshots = await Snapshots.open({
  root,
  dataDir,
  gitPath,
  afterFile: () => process.exit(72),
});
await snapshots.restore(before, after);

import { measureConstraints } from "./stage-02-db.mjs";

console.log(JSON.stringify(await measureConstraints(), null, 2));

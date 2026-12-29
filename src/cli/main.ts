import { runCli } from "./index.ts";

process.exitCode = await runCli(process.argv.slice(2));

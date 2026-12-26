import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAgyServer, helmBackend, localBackend } from "./agy-mcp.js";

async function main() {
  const {
    values: { cli, work, helm, account, keyFile },
  } = parseArgs({
    options: {
      cli: { type: "string" },
      work: { type: "string" },
      helm: { type: "string" },
      account: { type: "string" },
      keyFile: { type: "string" },
    },
  });
  const backend =
    cli && work && !helm && !account && !keyFile
      ? localBackend({ cli, work, home: homedir() })
      : helm && account && keyFile && isAbsolute(keyFile) && !cli && !work
        ? helmBackend({
            origin: helm,
            account,
            key: () => {
              const info = statSync(keyFile);
              if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
                throw Error("private_key_file_required");
              return readFileSync(keyFile, "utf8");
            },
          })
        : null;
  if (!backend) throw Error("invalid_mode");
  const server = createAgyServer(backend);
  await server.connect(new StdioServerTransport());
  const close = () => void server.close();
  process.stdin.once("end", close);
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}
main().catch(() => {
  console.error(
    "Agy MCP setup failed. Check the local CLI and work paths or the fixed Helm origin, account and private key file.",
  );
  process.exitCode = 1;
});

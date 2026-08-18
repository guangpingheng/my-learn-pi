import { pathToFileURL } from "node:url";

import { loadEnv } from "../../../src/config/env.js";
import { OpenAICompatibleProvider } from "../../../src/llm/openai-compatible-provider.js";
import { runAgentLoop } from "../s01-agent-loop/main.js";

function printHelp(): void {
  console.log(`S02 OpenAI-Compatible Streaming Provider

用法:
  npm run s02 -- --help
  npm run s02 -- "你好，请介绍一下自己"

运行真实请求前，在 .env 或环境变量中设置 OPENAI_API_KEY、OPENAI_BASE_URL 和 OPENAI_MODEL。
`);
}

function loadDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    printHelp();
    return;
  }

  loadDotEnv();
  const config = loadEnv();
  const provider = new OpenAICompatibleProvider(config);
  const prompt = args.join(" ") || "你好，请用一句话介绍一下自己。";

  await runAgentLoop(provider, [{ role: "user", content: prompt }], {
    onEvent: (event) => {
      if (event.type === "text-delta") {
        process.stdout.write(event.text);
      } else if (event.type === "done") {
        process.stdout.write("\n");
      } else if (event.type === "tool-call") {
        process.stdout.write(`\n[tool-call] ${event.name}\n`);
      }
    },
  });
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

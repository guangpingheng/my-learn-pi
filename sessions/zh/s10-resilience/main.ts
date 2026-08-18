import { pathToFileURL } from "node:url";

import type { StreamEvent } from "../../../src/protocol/events.js";
import { Budget } from "./budget.js";
import { ResiliencePolicy } from "./policy.js";

export async function runResilienceExample(): Promise<string> {
  const events: StreamEvent[] = [];
  const policy = new ResiliencePolicy({
    budget: new Budget({ request: 1 }),
    retry: {
      maxAttempts: 2,
      sleep: async () => undefined,
      onEvent: (event) => events.push(event),
    },
  });
  let attempts = 0;

  const result = await policy.run(
    async () => {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error("模拟 503"), { status: 503 });
      }
      return "成功";
    },
    { kind: "request" },
  );

  const retryCount = events.filter((event) => event.type === "retry").length;
  return `结果: ${result}；尝试次数: ${attempts}；重试事件: ${retryCount}`;
}

function printUsage(): void {
  console.log(`S10 resilience policies

用法:
  npm run s10 -- --help
  npm run s10

示例使用注入的 sleep 和固定的 503 故障，不读取凭据，也不会访问网络。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    runResilienceExample()
      .then((result) => console.log(result))
      .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
      });
  }
}

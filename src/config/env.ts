export interface AppConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

const defaultBaseUrl = "https://api.openai.com/v1";

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const apiKey = source.OPENAI_API_KEY?.trim();
  const model = source.OPENAI_MODEL?.trim();

  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is required");
  }

  if (!model) {
    throw new Error("OPENAI_MODEL is required");
  }

  return {
    apiKey,
    baseUrl: source.OPENAI_BASE_URL?.trim() || defaultBaseUrl,
    model,
  };
}

import type { Message } from "../../../src/protocol/messages.js";

/**
 * Estimate tokens with a deterministic character heuristic.
 *
 * This is deliberately an estimate, not a provider tokenizer. Four JSON
 * characters per token is conservative enough for a small teaching budget
 * while keeping examples reproducible across providers.
 */
export function estimateTokens(messages: Message[]): number {
  return messages.reduce((total, message) => {
    const serialized = JSON.stringify(message);
    return total + Math.max(1, Math.ceil(serialized.length / 4));
  }, 0);
}

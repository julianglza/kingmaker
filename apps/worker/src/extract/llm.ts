import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import type { LlmUsage } from '@app/core';
import { ExtractionSchema, type ExtractionOutput } from './schema';

export interface LlmRequest {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  effort: 'low' | 'medium' | 'high';
  /** Pictures shown after the text, each under its own label saying which post it belongs to. */
  images?: { label: string; url: string }[];
}

export interface LlmResult {
  /** null when the model declined or the output did not match the schema. */
  output: ExtractionOutput | null;
  stopReason: string | null;
  usage: LlmUsage;
}

export type LlmExtract = (req: LlmRequest) => Promise<LlmResult>;

/**
 * Calls Claude with a schema enforced, so the reply is always valid structured data. The schema
 * is a parameter so the eval harness can try a variant without touching the production one.
 */
export function createAnthropicCaller<T>(apiKey: string | undefined, schema: z.ZodType<T>) {
  let client: Anthropic | undefined;
  return async (req: LlmRequest): Promise<{ output: T | null; stopReason: string | null; usage: LlmUsage }> => {
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
    client ??= new Anthropic({ apiKey });
    const res = await client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens,
      // The instructions are the same for every batch, so they are cached: later calls in a run
      // read them at a fraction of the price and start answering sooner.
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: req.images?.length
            ? [
                { type: 'text', text: req.user },
                ...req.images.flatMap((image) => [
                  { type: 'text' as const, text: image.label },
                  { type: 'image' as const, source: { type: 'url' as const, url: image.url } },
                ]),
              ]
            : req.user,
        },
      ],
      output_config: { format: zodOutputFormat(schema), effort: req.effort },
    });
    // Parsed here and not by the SDK helper, which throws on a reply cut off mid-JSON. That reply
    // was still billed, so it has to come back with its usage for the cost to be recorded.
    let output: T | null = null;
    const text = res.content.find((block) => block.type === 'text')?.text;
    if (res.stop_reason === 'end_turn' && text) {
      try {
        const parsed = schema.safeParse(JSON.parse(text));
        if (parsed.success) output = parsed.data;
      } catch {
        // not JSON: treated like a refusal
      }
    }
    return {
      output,
      stopReason: res.stop_reason,
      usage: {
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
        cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
      },
    };
  };
}

/** The production extractor: Claude with the extraction schema enforced. */
export function createAnthropicExtractor(apiKey: string | undefined): LlmExtract {
  return createAnthropicCaller<ExtractionOutput>(apiKey, ExtractionSchema);
}

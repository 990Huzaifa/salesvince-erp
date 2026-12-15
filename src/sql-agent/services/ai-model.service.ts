import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatOpenAI } from '@langchain/openai';

type Gpt5ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';

interface BuildModelOptions {
  model: string;
  maxTokens: number;
  temperature?: number;
  reasoningEffort?: Gpt5ReasoningEffort;
  streaming?: boolean;
  cacheKey: string;
}

@Injectable()
export class AiModelService {
  constructor(private readonly configService: ConfigService) {}

  private getApiKey(): string {
    const key = this.configService
      .get<string>('OPENAI_API_KEY')
      ?.trim();

    if (!key) {
      throw new Error('OPENAI_API_KEY is missing in .env');
    }

    return key;
  }

  private getSqlModelName(): string {
    return (
      this.configService.get<string>('SQL_AGENT_MODEL')?.trim() ||
      'gpt-5-mini'
    );
  }

  private getAnswerModelName(): string {
    return (
      this.configService.get<string>('ANSWER_MODEL')?.trim() ||
      'gpt-4.1-mini'
    );
  }

  private getSqlReasoningEffort(): Gpt5ReasoningEffort {
    const effort =
      this.configService
        .get<string>('SQL_REASONING_EFFORT')
        ?.trim()
        .toLowerCase() || 'minimal';

    const allowed: Gpt5ReasoningEffort[] = [
      'minimal',
      'low',
      'medium',
      'high',
    ];

    return allowed.includes(effort as Gpt5ReasoningEffort)
      ? (effort as Gpt5ReasoningEffort)
      : 'minimal';
  }

  /**
   * LangChain already treats these as reasoning models and sends
   * `max_completion_tokens` (or the Responses API) instead of `max_tokens`.
   */
  private langchainKnowsReasoningModel(model: string): boolean {
    const name = model.trim().toLowerCase();
    return name.startsWith('gpt-5') || /^o\d/.test(name);
  }

  /**
   * Newer reasoning models (gpt-6.2-sol and later) reject `max_tokens`
   * with HTTP 400, but this LangChain version does not remap them.
   */
  private needsMaxCompletionTokens(model: string): boolean {
    const name = model.trim().toLowerCase();
    return name.startsWith('gpt-6') || name.includes('/gpt-6');
  }

  private buildModel(options: BuildModelOptions): ChatOpenAI {
    const commonOptions = {
      apiKey: this.getApiKey(),
      model: options.model,

      // Prevent unnecessarily long model responses.
      maxTokens: options.maxTokens,

      // Prevent requests hanging indefinitely.
      timeout: 30_000,

      // Retries help transient failures, but too many retries increase latency.
      maxRetries: 1,

      streaming: options.streaming ?? false,
    };

    if (this.langchainKnowsReasoningModel(options.model)) {
      return new ChatOpenAI({
        ...commonOptions,

        // Recommended for GPT-5 tool-calling and agent workflows.
        useResponsesApi: true,

        // Main GPT-5 latency control.
        reasoning: {
          effort: options.reasoningEffort ?? 'minimal',
        },

        // Keep visible responses short.
        verbosity: 'low',

        // Helps cache repeated system instructions/schema prefixes.
        promptCacheKey: options.cacheKey,
      });
    }

    if (this.needsMaxCompletionTokens(options.model)) {
      return new ChatOpenAI({
        ...commonOptions,

        // -1 makes LangChain omit max_tokens. These models reject that field.
        maxTokens: -1,

        // Chat Completions name for the same limit. Passed through modelKwargs
        // because LangChain would otherwise keep sending max_tokens.
        modelKwargs: {
          max_completion_tokens: options.maxTokens,
          reasoning_effort: options.reasoningEffort ?? 'minimal',
        },
      });
    }

    return new ChatOpenAI({
      ...commonOptions,
      temperature: options.temperature ?? 0,
    });
  }

  private getSqlMaxTokens(): number {
    const raw = this.configService.get<string>('SQL_AGENT_MAX_TOKENS')?.trim();
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    // CTEs with repeated UUIDs / joins need headroom; reasoning models
    // may also spend part of the budget on reasoning tokens.
    if (Number.isFinite(parsed) && parsed >= 400) {
      return parsed;
    }
    return 2000;
  }

  getSqlModel(): ChatOpenAI {
    return this.buildModel({
      model: this.getSqlModelName(),
      reasoningEffort: this.getSqlReasoningEffort(),
      maxTokens: this.getSqlMaxTokens(),
      temperature: 0,
      streaming: false,
      cacheKey: 'sql-agent-schema-v1',
    });
  }

  getAnswerModel(): ChatOpenAI {
    return this.buildModel({
      model: this.getAnswerModelName(),

      // Used only if ANSWER_MODEL is also a reasoning model (GPT-5 / GPT-6).
      reasoningEffort: 'minimal',

      maxTokens: 800,
      temperature: 0.2,
      streaming: true,
      cacheKey: 'sql-agent-answer-v1',
    });
  }
}
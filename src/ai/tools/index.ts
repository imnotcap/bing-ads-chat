import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { AnyTool } from './context';
import { adReviewTools } from './adReview';
import { bidReviewTools } from './bidReview';
import { displayTools } from './display';
import { extensionTools } from './extensions';
import { findTools } from './find';
import { googleTools } from './google';
import { metaTools } from './meta';
import { metaExpertTools } from './metaExpert';
import { metaMoreTools } from './metaMore';
import { negativeTools } from './negatives';
import { merchantTools } from './merchant';
import { noteTools } from './notes';
import { varegruppeTools } from './varegrupper';
import { researchTools } from './research';
import { stockTools } from './stock';
export { TERMINAL_TOOLS } from './display';
import { inventarlandTools } from './inventarland';
import { readTools } from './read';
import { targetingTools } from './targeting';
import { targetingReviewTools } from './targetingReview';
import { trainingTools } from './training';
import { writeTools } from './write';

export const ALL_TOOLS: AnyTool[] = [...findTools, ...researchTools, ...adReviewTools, ...readTools, ...merchantTools, ...negativeTools, ...bidReviewTools, ...googleTools, ...inventarlandTools, ...writeTools, ...targetingTools, ...targetingReviewTools, ...stockTools, ...extensionTools, ...metaTools, ...metaExpertTools, ...metaMoreTools, ...noteTools, ...varegruppeTools, ...trainingTools, ...displayTools];

const byName = new Map(ALL_TOOLS.map((t) => [t.name, t]));

export function getTool(name: string): AnyTool | undefined {
  return byName.get(name);
}

/** Tool definitions for the Messages API (stable order keeps the prompt cache warm). */
export function toolDefinitions(tools: AnyTool[] = ALL_TOOLS): Anthropic.Beta.BetaTool[] {
  return tools.map((t) => {
    const { $schema: _ignored, ...schema } = z.toJSONSchema(t.schema, { io: 'input' }) as Record<string, unknown>;
    void _ignored;
    return {
      name: t.name,
      description: t.description,
      input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
      // Streaming request: tool input streams as it is generated; the agent validates it with zod.
      eager_input_streaming: true,
    };
  });
}

export type { AnyTool, ToolContext, ToolOutput, PlannedChange } from './context';

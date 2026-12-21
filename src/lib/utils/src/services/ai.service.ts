import { openRouterClient } from "../config/openrouter.js";
import { jsonrepair } from "jsonrepair";

const cleanJsonText = (text: string): string => {
  const cleaned = text.replace(/```json|```/gi, "").trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");

  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }

  return cleaned;
};

const parseJsonText = <T>(text: string): T | null => {
  const cleaned = cleanJsonText(text);

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    try {
      return JSON.parse(jsonrepair(cleaned)) as T;
    } catch {
      return null;
    }
  }
};

/**
 * Service to handle AI text generation using OpenRouter.
 */
export class AIService {
  private static readonly MODEL =
    process.env.OPENROUTER_MODEL || "deepseek/deepseek-v4-flash:free";
  private static readonly SYSTEM_PROMPT =
    "You are a helpful, professional AI career assistant. When asked for JSON, return only valid JSON with no markdown.";

  /**
   * Generates a chat response from OpenRouter.
   * @param prompt The user's prompt/query.
   * @returns The generated string response.
   */
  static async generateChatResponse(prompt: string): Promise<string> {
    try {
      const completion = await openRouterClient.chat.completions.create({
        model: this.MODEL,
        messages: [
          {
            role: "system",
            content: this.SYSTEM_PROMPT,
          },
          {
            role: "user",
            content: prompt,
          },
        ],
      });

      return completion.choices[0]?.message?.content || "No response generated.";
    } catch (error: any) {
      console.error("OpenRouter API Error:", error.message);
      throw new Error(`AI generation failed: ${error.message}`);
    }
  }

  static async generateJsonResponse<T>(prompt: string): Promise<T> {
    const rawText = await this.generateChatResponse(prompt);
    const parsed = parseJsonText<T>(rawText);

    if (parsed) {
      return parsed;
    }

    const repairedText = await this.generateChatResponse(`
Convert this malformed JSON-like AI response into valid JSON only.
Preserve useful resume/career data.
Remove random OCR/PDF garbage text that cannot fit the requested schema.
Do not add markdown, comments, explanations, or surrounding text.

Malformed response:
"""
${rawText.slice(0, 24_000)}
"""`);

    const repaired = parseJsonText<T>(repairedText);

    if (repaired) {
      return repaired;
    }

    console.error("AI returned invalid JSON:", rawText.slice(0, 1000));
    throw new Error("AI returned invalid JSON. Please try again.");
  }
}

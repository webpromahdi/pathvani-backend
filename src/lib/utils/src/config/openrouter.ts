import OpenAI from "openai";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

if (!OPENROUTER_API_KEY) {
  throw new Error("OPENROUTER_API_KEY is required");
}

// Create a singleton instance of the OpenAI client configured for OpenRouter
export const openRouterClient = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: OPENROUTER_API_KEY,
  defaultHeaders: {
    "HTTP-Referer": process.env.CLIENT_URL || "http://localhost:5173", // Optional, for including your app on openrouter.ai rankings.
    "X-Title": "AI Career SaaS", // Optional. Shows in rankings on openrouter.ai.
  },
});

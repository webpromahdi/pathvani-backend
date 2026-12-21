import TryCatch from "../middlewares/trycatch.js";
import { AuthenticatedRequest } from "../middlewares/isAuth.js";
import User from "../models/User.js";
import { AIService } from "../services/ai.service.js";
import { PDFService } from "../services/pdf.service.js";
import {
  buildResumePrompt,
  generateInterviewPrompt,
  JobMatcherPrompt,
  ResumeAnalyserPrompt,
} from "../config/prompt.js";

type JsonResponse = Record<string, unknown>;

const MAX_RESUME_TEXT_LENGTH = 24_000;

const resumeTextPrompt = (prompt: string, resumeText: string) => {
  const truncatedText =
    resumeText.length > MAX_RESUME_TEXT_LENGTH
      ? `${resumeText.slice(0, MAX_RESUME_TEXT_LENGTH)}\n\n[Resume text truncated for length]`
      : resumeText;

  return `${prompt}

Resume text extracted from the uploaded PDF:
"""
${truncatedText}
"""`;
};

const canUserMakeRequest = async (req: AuthenticatedRequest) => {
  const user = await User.findById(req.user?._id);
  return Boolean(user?.canMakeRequest());
};

export const analyseResume = TryCatch(
  async (req: AuthenticatedRequest, res) => {
    const { pdfBase64 } = req.body;

    if (!pdfBase64 || typeof pdfBase64 !== "string") {
      return res.status(400).json({
        message: "PDF data is required",
      });
    }

    if (!(await canUserMakeRequest(req))) {
      return res.status(403).json({
        message: "Upgrade Your plan to continue",
      });
    }

    const resumeText = await PDFService.extractText(pdfBase64);
    const jsonResponse = await AIService.generateJsonResponse<JsonResponse>(
      resumeTextPrompt(ResumeAnalyserPrompt, resumeText)
    );

    res.json(jsonResponse);
  }
);

export const jobMatcher = TryCatch(async (req: AuthenticatedRequest, res) => {
  const { mode, skills, experience, pdfBase64 } = req.body;

  if (!mode) return res.status(400).json({ message: "Mode is required" });
  if (mode === "manual" && (!skills?.length || !experience?.trim())) {
    return res.status(400).json({
      message: "Skills and experience are required",
    });
  }

  if (mode === "resume" && !pdfBase64) {
    return res.status(400).json({
      message: "PDF is required",
    });
  }

  if (!(await canUserMakeRequest(req))) {
    return res.status(403).json({
      message: "Upgrade Your plan to continue",
    });
  }

  let prompt = JobMatcherPrompt(mode, skills, experience);

  if (mode === "resume") {
    const resumeText = await PDFService.extractText(pdfBase64);
    prompt = resumeTextPrompt(prompt, resumeText);
  }

  const jsonResponse = await AIService.generateJsonResponse<JsonResponse>(
    prompt
  );

  res.json(jsonResponse);
});

export const generateInterview = TryCatch(
  async (req: AuthenticatedRequest, res) => {
    const { mode, round, skills, experience, pdfBase64 } = req.body;

    if (!mode || !round) {
      return res.status(400).json({ message: "Mode and round are required" });
    }

    if (mode === "manual" && (!skills?.length || !experience?.trim())) {
      return res.status(400).json({
        message: "Skills and experience are required",
      });
    }

    if (mode === "resume" && !pdfBase64) {
      return res.status(400).json({
        message: "PDF is required",
      });
    }

    if (!(await canUserMakeRequest(req))) {
      return res.status(403).json({
        message: "Upgrade Your plan to continue",
      });
    }

    let prompt = generateInterviewPrompt(round, mode, skills, experience);

    if (mode === "resume") {
      const resumeText = await PDFService.extractText(pdfBase64);
      prompt = resumeTextPrompt(prompt, resumeText);
    }

    const jsonResponse = await AIService.generateJsonResponse<JsonResponse>(
      prompt
    );

    res.json(jsonResponse);
  }
);

export const buildResume = TryCatch(async (req: AuthenticatedRequest, res) => {
  const { mode, formData, pdfBase64 } = req.body;

  if (!mode) return res.status(400).json({ message: "Mode is required" });

  if (mode === "manual" && !formData) {
    return res.status(400).json({
      message: "form data is required",
    });
  }

  if (mode === "improve" && !pdfBase64) {
    return res.status(400).json({
      message: "PDF is required",
    });
  }

  if (!(await canUserMakeRequest(req))) {
    return res.status(403).json({
      message: "Upgrade Your plan to continue",
    });
  }

  let prompt = buildResumePrompt(mode, formData);

  if (mode === "improve") {
    const resumeText = await PDFService.extractText(pdfBase64);
    prompt = resumeTextPrompt(prompt, resumeText);
  }

  const jsonResponse = await AIService.generateJsonResponse<JsonResponse>(
    prompt
  );

  res.json(jsonResponse);
});

// @desc    Generate a chat response using OpenRouter (DeepSeek Model)
// @route   POST /api/ai/chat
// @access  Private
export const openRouterChat = TryCatch(async (req: AuthenticatedRequest, res) => {
  const { prompt } = req.body;

  if (!prompt || typeof prompt !== "string") {
    return res.status(400).json({
      success: false,
      message: "Please provide a valid prompt string.",
    });
  }

  const response = await AIService.generateChatResponse(prompt);

  res.status(200).json({
    success: true,
    response,
  });
});

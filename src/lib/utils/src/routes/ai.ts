import express from "express";
import { isAuth } from "../middlewares/isAuth.js";
import {
  analyseResume,
  buildResume,
  generateInterview,
  jobMatcher,
  openRouterChat,
} from "../controllers/ai.js";

const router = express.Router();

router.post("/analyse", isAuth, analyseResume);
router.post("/job-matcher", isAuth, jobMatcher);
router.post("/interview", isAuth, generateInterview);
router.post("/resume-build", isAuth, buildResume);
router.post("/chat", isAuth, openRouterChat);

export default router;

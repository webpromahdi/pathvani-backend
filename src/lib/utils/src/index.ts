import dotenv from "dotenv";
dotenv.config({ quiet: true });

import express from "express";
import connectDB from "./config/db.js";
import userRoutes from "./routes/user.js";
import aiRoutes from "./routes/ai.js";
import cors from "cors";
import axios from "axios";

// ── Keep-alive ping for Render free tier ──
const BACKEND_URL = process.env.BACKEND_URL;
if (process.env.NODE_ENV === "production" && BACKEND_URL) {
  setInterval(() => {
    axios.get(BACKEND_URL).catch((err) => {
      console.error(`Keep-alive error: ${err.message}`);
    });
  }, 30_000);
}

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_URL || "*",
    credentials: true,
  })
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

app.use("/api/user", userRoutes);
app.use("/api/ai", aiRoutes);

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();
    console.log("DB connected");

    app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start server: ${message}`);
    process.exit(1);
  }
};

startServer();

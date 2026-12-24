import { Router } from "express";
import { sendSuccess } from "../../utils/response.js";
import { recommendProductsWithAI } from "./ai.service.js";

const router = Router();

// Public AI recommendation assistant (no private user data exposed; key stays server-side)
router.post("/recommend", async (req, res) => {
  const data = await recommendProductsWithAI(req.body?.query);
  return sendSuccess(res, data, "AI recommendations generated");
});

export default router;

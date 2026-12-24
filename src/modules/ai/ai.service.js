import { GoogleGenAI, Type } from "@google/genai";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/response.js";

/**
 * Mandatory AI Integration: Gemini-powered Product Recommendation Engine
 * Strictly grounded in live approved MongoDB catalog records.
 * API key stays exclusively on the Express backend (`GEMINI_API_KEY`).
 */
export async function recommendProductsWithAI(userQuery) {
  const query = String(userQuery || "").trim();
  if (query.length < 3 || query.length > 400) {
    throw new AppError("Please describe what you need (3 to 400 characters).", 400, "INVALID_AI_QUERY");
  }

  const productsCol = getCollection(COLLECTIONS.PRODUCTS);
  const catalog = await productsCol
    .find(
      { status: "approved" },
      {
        projection: {
          title: 1,
          slug: 1,
          categoryName: 1,
          shortDescription: 1,
          price: 1,
          discountPrice: 1,
          effectivePrice: 1,
          fileType: 1,
          tags: 1,
          software: 1,
          sellerName: 1,
          sellerVerified: 1,
          thumbnailUrl: 1,
          ratingAvg: 1,
          ratingCount: 1,
          totalSales: 1,
        },
      }
    )
    .sort({ totalSales: -1, ratingAvg: -1 })
    .limit(40)
    .toArray();

  if (catalog.length === 0) {
    return {
      query,
      summary: "The marketplace catalog currently has no approved products to recommend.",
      recommendations: [],
      source: "empty_catalog",
    };
  }

  if (!env.GEMINI_API_KEY) {
    throw new AppError(
      "AI recommendations are not configured on the server yet. Please set GEMINI_API_KEY in server/.env.",
      503,
      "AI_NOT_CONFIGURED"
    );
  }

  const compactCatalog = catalog.map((p) => ({
    id: String(p._id),
    title: p.title,
    category: p.categoryName,
    description: p.shortDescription,
    price: p.discountPrice ?? p.price,
    fileType: p.fileType,
    tags: (p.tags || []).slice(0, 6),
    software: (p.software || []).slice(0, 4),
    rating: p.ratingAvg || 0,
    sales: p.totalSales || 0,
  }));

  const prompt = [
    "You are PixelMart's concise digital product concierge.",
    "Recommend up to 4 BEST matching products strictly from the provided catalog JSON.",
    "Never invent product IDs or products not in the catalog.",
    `User request: "${query}"`,
    `Catalog JSON: ${JSON.stringify(compactCatalog)}`,
  ].join("\n\n");

  try {
    const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    const response = await ai.models.generateContent({
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      contents: prompt,
      config: {
        temperature: 0.3,
        responseMimeType: "application/json",
        responseJsonSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: "One or two concise sentences explaining the curated recommendations.",
            },
            recommendations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  productId: { type: Type.STRING },
                  reason: { type: Type.STRING, description: "Short reason this asset fits the query." },
                  matchScore: { type: Type.INTEGER, description: "Match score from 1 to 100." },
                },
                required: ["productId", "reason", "matchScore"],
              },
            },
          },
          required: ["summary", "recommendations"],
        },
      },
    });

    const parsed = JSON.parse(response.text || "{}");
    const byId = new Map(catalog.map((p) => [String(p._id), p]));

    const recommendations = [];
    for (const rec of parsed.recommendations || []) {
      const product = byId.get(String(rec.productId));
      if (!product) continue;
      recommendations.push({
        product: {
          id: String(product._id),
          slug: product.slug,
          title: product.title,
          categoryName: product.categoryName,
          shortDescription: product.shortDescription,
          price: product.price,
          discountPrice: product.discountPrice,
          fileType: product.fileType,
          thumbnailUrl: product.thumbnailUrl,
          sellerName: product.sellerName,
          sellerVerified: Boolean(product.sellerVerified),
          ratingAvg: product.ratingAvg || 0,
          ratingCount: product.ratingCount || 0,
          totalSales: product.totalSales || 0,
        },
        reason: String(rec.reason || "Strong match for your project requirements.").slice(0, 220),
        matchScore: Math.max(50, Math.min(100, Number(rec.matchScore) || 85)),
      });
      if (recommendations.length >= 4) break;
    }

    return {
      query,
      summary: String(parsed.summary || "Here are the top matching assets from PixelMart.").slice(0, 400),
      recommendations,
      source: "gemini",
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    };
  } catch (err) {
    console.error("[Gemini AI Error]", err?.message || err);
    throw new AppError(
      "AI recommendation service is temporarily unavailable. Please try again in a moment.",
      502,
      "AI_UPSTREAM_ERROR"
    );
  }
}

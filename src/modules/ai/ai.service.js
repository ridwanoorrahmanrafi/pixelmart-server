import { GoogleGenAI, Type } from "@google/genai";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/response.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatProductPayload(product) {
  return {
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
  };
}

function isTransientGeminiError(err) {
  const msg = String(err?.message || err || "").toUpperCase();
  const status = Number(err?.status || err?.code || 0);
  return (
    status === 429 ||
    status === 500 ||
    status === 503 ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("HIGH DEMAND") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("OVERLOADED") ||
    msg.includes("503") ||
    msg.includes("429")
  );
}

function buildCatalogFallback(catalog, query) {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !["for", "and", "the", "with", "that", "under", "need", "want"].includes(t));

  const maxPriceMatch = query.match(/under\s*\$?\s*(\d+(?:\.\d+)?)/i);
  const maxPrice = maxPriceMatch ? Number(maxPriceMatch[1]) : null;

  const scored = catalog
    .map((product) => {
      const haystack = [
        product.title,
        product.categoryName,
        product.shortDescription,
        product.fileType,
        ...(product.tags || []),
        ...(product.software || []),
      ]
        .join(" ")
        .toLowerCase();

      const matched = tokens.filter((t) => haystack.includes(t));
      const price = Number(product.discountPrice ?? product.price ?? 0);
      const priceBonus = maxPrice !== null && price <= maxPrice ? 2 : 0;
      const score = matched.length * 10 + priceBonus + (product.ratingAvg || 0) + Math.min(3, (product.totalSales || 0) / 100);
      return { product, matched, score, price };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const recommendations = scored.map(({ product, matched }, idx) => ({
    product: formatProductPayload(product),
    reason:
      matched.length > 0
        ? `Matches your search keywords (${matched.slice(0, 3).join(", ")}) in ${product.categoryName}.`
        : `Popular top-rated asset in ${product.categoryName} with ${product.totalSales || 0} sales.`,
    matchScore: Math.max(60, Math.min(92, (matched.length > 0 ? 78 + matched.length * 4 : 68) - idx * 3)),
  }));

  return {
    query,
    summary: "Gemini AI is experiencing brief high demand, so here are the closest live matches from our approved MongoDB catalog.",
    recommendations,
    source: "catalog_fallback",
  };
}

export async function recommendProductsWithAI(userQuery) {
  const query = String(userQuery || "").trim();
  if (query.length < 3 || query.length > 400) {
    throw new AppError("Please describe what you need (3 to 400 characters).", 400, "INVALID_AI_QUERY");
  }

  const catalog = await getCollection(COLLECTIONS.PRODUCTS)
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
      summary: "The marketplace currently has no approved products to recommend.",
      recommendations: [],
      source: "empty_catalog",
    };
  }

  if (!env.GEMINI_API_KEY) {
    throw new AppError("AI recommendations are not configured on the server yet.", 503, "AI_NOT_CONFIGURED");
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

  const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  let lastError = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          temperature: 0.3,
          responseMimeType: "application/json",
          responseJsonSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING, description: "One or two concise sentences explaining the matches." },
              recommendations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    productId: { type: Type.STRING },
                    reason: { type: Type.STRING },
                    matchScore: { type: Type.INTEGER },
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
          product: formatProductPayload(product),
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
        model,
      };
    } catch (err) {
      lastError = err;
      if (attempt < 2 && isTransientGeminiError(err)) {
        await sleep(700);
        continue;
      }
      break;
    }
  }

  console.error("[Gemini AI Error]", lastError?.message || lastError);
  if (isTransientGeminiError(lastError)) {
    return buildCatalogFallback(catalog, query);
  }
  throw new AppError("AI recommendation service is temporarily unavailable. Please try again.", 502, "AI_UPSTREAM_ERROR");
}

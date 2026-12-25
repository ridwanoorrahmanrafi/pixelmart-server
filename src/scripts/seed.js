import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ObjectId } from "mongodb";
import { closeDB, COLLECTIONS, connectDB, getCollection } from "../config/db.js";
import { env } from "../config/env.js";
import { getFirebaseAuth, hasFirebaseServiceAccount, initFirebaseAdmin } from "../config/firebase.js";
import { roundMoney, slugify } from "../utils/response.js";
import { ensurePrivateStorageDir, formatFileSize } from "../utils/uploadPath.js";

/**
 * Idempotent Seed Script for PixelMart (6 core collections)
 * Populates:
 *   - Admin, 3 Sellers (2 verified, 1 standard), 2 Buyers, 1 pending seller applicant
 *   - 6 active categories
 *   - 18 digital products (15 approved, 2 pending, 1 rejected) + real downloadable files in storage/private
 *   - Historical paid/pending/failed orders spanning 6 months for real MongoDB aggregation charts
 *   - Matching sanitized payment validation records
 *   - 6 verified-buyer product reviews (and recalculated product ratingAvg / ratingCount)
 *   - 2 active Admin coupons embedded in Admin `users.coupons[]`
 */

function writeSampleAssetFile(storageKey, title, fileType, version) {
  ensurePrivateStorageDir();
  const fullPath = path.join(env.PRIVATE_STORAGE_DIR, storageKey);
  if (!fs.existsSync(fullPath)) {
    const content = [
      `PixelMart Digital Asset Package`,
      `================================`,
      `Product: ${title}`,
      `Format:  ${fileType}`,
      `Version: v${version}`,
      ``,
      `Thank you for purchasing from PixelMart.`,
      `This sample downloadable package verifies authenticated private storage delivery.`,
      `Generated at: ${new Date().toISOString()}`,
    ].join("\n");
    fs.writeFileSync(fullPath, content, "utf8");
  }
  const stat = fs.statSync(fullPath);
  return { sizeBytes: stat.size, sizeLabel: formatFileSize(stat.size) };
}

async function ensureUserAccount(firebaseAuth, usersCol, { name, email, password, image, role, phone, bio, sellerProfile }) {
  const normalizedEmail = email.toLowerCase();
  let firebaseUid = null;

  if (firebaseAuth && hasFirebaseServiceAccount()) {
    try {
      const fbUser = await firebaseAuth.getUserByEmail(normalizedEmail);
      firebaseUid = fbUser.uid;
    } catch (err) {
      if (err?.code === "auth/user-not-found") {
        const created = await firebaseAuth.createUser({
          email: normalizedEmail,
          password,
          displayName: name,
        });
        firebaseUid = created.uid;
      } else {
        console.warn(`[Seed] Firebase user sync skipped for ${normalizedEmail}:`, err?.message || err);
      }
    }
  }

  const existing = await usersCol.findOne({ email: normalizedEmail });
  const now = new Date();
  const baseFields = {
    name,
    email: normalizedEmail,
    image,
    role,
    status: "active",
    phone: phone || "",
    bio: bio || "",
    updatedAt: now,
  };
  if (firebaseUid) baseFields.firebaseUid = firebaseUid;
  if (sellerProfile) baseFields.sellerProfile = sellerProfile;

  if (!existing) {
    const doc = {
      ...baseFields,
      wishlist: [],
      sellerProfile: sellerProfile || {
        storeName: "",
        storeDescription: "",
        contactEmail: "",
        contactPhone: "",
        portfolioUrl: "",
        applicationStatus: "none",
        rejectionReason: "",
        submittedAt: null,
        reviewedAt: null,
        verificationStatus: "none",
        verificationNote: "",
        verifiedAt: null,
      },
      createdAt: now,
    };
    const res = await usersCol.insertOne(doc);
    return usersCol.findOne({ _id: res.insertedId });
  }

  await usersCol.updateOne({ _id: existing._id }, { $set: baseFields });
  return usersCol.findOne({ _id: existing._id });
}

function monthsAgo(offset, day = 12) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - offset);
  d.setUTCDate(Math.min(day, 26));
  d.setUTCHours(10, 30, 0, 0);
  return d;
}

async function seed() {
  await connectDB();
  initFirebaseAdmin();
  const auth = hasFirebaseServiceAccount() ? getFirebaseAuth() : null;
  if (!auth) {
    console.log("[Seed] No Firebase service account configured — seeding MongoDB docs only (emails auto-link on first Firebase login).");
  }

  const usersCol = getCollection(COLLECTIONS.USERS);
  const categoriesCol = getCollection(COLLECTIONS.CATEGORIES);
  const productsCol = getCollection(COLLECTIONS.PRODUCTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);
  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const reviewsCol = getCollection(COLLECTIONS.REVIEWS);

  console.log("[Seed] Creating / syncing user accounts...");

  const admin = await ensureUserAccount(auth, usersCol, {
    name: "PixelMart Admin",
    email: env.SEED_ADMIN_EMAIL,
    password: env.SEED_ADMIN_PASSWORD,
    image: "/assets/avatars/admin.svg",
    role: "admin",
    phone: "+880 1700-000001",
    bio: "Marketplace operations, quality moderation, and creator trust lead.",
  });

  // Seed 2 coupons embedded directly in Admin users.coupons[] (Optional 3, keeps 6 collections)
  const existingCoupons = Array.isArray(admin.coupons) ? admin.coupons : [];
  if (existingCoupons.length === 0) {
    await usersCol.updateOne(
      { _id: admin._id },
      {
        $set: {
          coupons: [
            {
              code: "WELCOME15",
              description: "15% off your first digital asset bundle (up to $20 off).",
              discountType: "percent",
              discountValue: 15,
              minOrderAmount: 20,
              maxDiscountAmount: 20,
              expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
              usageLimit: 200,
              usedCount: 2,
              usedBy: [],
              isActive: true,
              createdAt: monthsAgo(2, 5),
            },
            {
              code: "STUDIO10",
              description: "Flat $10 off orders over $40.",
              discountType: "fixed",
              discountValue: 10,
              minOrderAmount: 40,
              maxDiscountAmount: null,
              expiresAt: new Date(Date.now() + 120 * 24 * 60 * 60 * 1000),
              usageLimit: 100,
              usedCount: 1,
              usedBy: [],
              isActive: true,
              createdAt: monthsAgo(1, 8),
            },
          ],
        },
      }
    );
  }

  const seller1 = await ensureUserAccount(auth, usersCol, {
    name: "Farhana Rahman",
    email: "farhana@pixelmart.dev",
    password: env.SEED_SELLER_PASSWORD,
    image: "/assets/avatars/seller-1.svg",
    role: "seller",
    phone: "+880 1711-223344",
    bio: "Principal product designer crafting editorial Figma UI kits and SaaS dashboards.",
    sellerProfile: {
      storeName: "Kora Design Studio",
      storeDescription: "Modular Figma design systems, high-converting SaaS templates, and enterprise component libraries.",
      contactEmail: "hello@korastudio.dev",
      contactPhone: "+880 1711-223344",
      portfolioUrl: "https://korastudio.dev",
      applicationStatus: "approved",
      rejectionReason: "",
      submittedAt: monthsAgo(5, 4),
      reviewedAt: monthsAgo(5, 6),
      verificationStatus: "approved",
      verificationNote: "Registered design studio with verified portfolio.",
      verifiedAt: monthsAgo(4, 15),
    },
  });

  const seller2 = await ensureUserAccount(auth, usersCol, {
    name: "Arif Chowdhury",
    email: "arif@pixelmart.dev",
    password: env.SEED_SELLER_PASSWORD,
    image: "/assets/avatars/seller-2.svg",
    role: "seller",
    phone: "+880 1722-334455",
    bio: "Full-stack engineer shipping production Next.js starters, API kits, and developer handbooks.",
    sellerProfile: {
      storeName: "Northbound Code",
      storeDescription: "Clean TypeScript boilerplates, Next.js App Router templates, and technical architecture playbooks.",
      contactEmail: "support@northbound.dev",
      contactPhone: "+880 1722-334455",
      portfolioUrl: "https://northbound.dev",
      applicationStatus: "approved",
      rejectionReason: "",
      submittedAt: monthsAgo(5, 8),
      reviewedAt: monthsAgo(5, 10),
      verificationStatus: "approved",
      verificationNote: "Verified open-source maintainer and agency lead.",
      verifiedAt: monthsAgo(3, 20),
    },
  });

  const seller3 = await ensureUserAccount(auth, usersCol, {
    name: "Nadia Karim",
    email: "nadia@pixelmart.dev",
    password: env.SEED_SELLER_PASSWORD,
    image: "/assets/avatars/seller-3.svg",
    role: "seller",
    phone: "+880 1733-445566",
    bio: "Visual storyteller specializing in pitch decks, geometric vector systems, and editorial illustrations.",
    sellerProfile: {
      storeName: "Forma Visuals",
      storeDescription: "Crisp investor pitch decks, editorial illustration bundles, and presentation frameworks.",
      contactEmail: "nadia@formavisuals.co",
      contactPhone: "+880 1733-445566",
      portfolioUrl: "https://formavisuals.co",
      applicationStatus: "approved",
      rejectionReason: "",
      submittedAt: monthsAgo(4, 2),
      reviewedAt: monthsAgo(4, 4),
      verificationStatus: "pending",
      verificationNote: "Submitted brand studio portfolio for verification badge.",
      verifiedAt: null,
    },
  });

  const buyer1 = await ensureUserAccount(auth, usersCol, {
    name: "Tanvir Hossain",
    email: "tanvir@pixelmart.dev",
    password: env.SEED_BUYER_PASSWORD,
    image: "/assets/avatars/buyer-1.svg",
    role: "buyer",
    phone: "+880 1744-556677",
    bio: "Product engineer collecting crisp UI systems and Next.js starters.",
  });

  const buyer2 = await ensureUserAccount(auth, usersCol, {
    name: "Sadia Islam",
    email: "sadia@pixelmart.dev",
    password: env.SEED_BUYER_PASSWORD,
    image: "/assets/avatars/buyer-2.svg",
    role: "buyer",
    phone: "+880 1755-667788",
    bio: "Startup founder looking for launch-ready templates and investor decks.",
    sellerProfile: {
      storeName: "Papergrid Labs",
      storeDescription: "Minimalist notion templates, pitch kits, and startup operating handbooks.",
      contactEmail: "sadia@papergrid.co",
      contactPhone: "+880 1755-667788",
      portfolioUrl: "https://papergrid.co",
      applicationStatus: "pending",
      rejectionReason: "",
      submittedAt: monthsAgo(0, 10),
      reviewedAt: null,
      verificationStatus: "none",
      verificationNote: "",
      verifiedAt: null,
    },
  });

  console.log("[Seed] Ensuring 6 marketplace categories...");
  const categoryDefs = [
    { name: "Website Templates", slug: "website-templates", description: "Responsive landing pages, portfolios, and SaaS storefronts.", icon: "Globe", order: 1 },
    { name: "UI Kits & Design Systems", slug: "ui-kits", description: "Component libraries, design tokens, and mobile/web kits in Figma.", icon: "Layers", order: 2 },
    { name: "Source Code & Starters", slug: "source-code", description: "Production Next.js, Express, and full-stack TypeScript boilerplates.", icon: "Code2", order: 3 },
    { name: "Graphics & Vectors", slug: "graphics-vectors", description: "Editorial illustrations, icon packs, mockups, and brand kits.", icon: "Sparkles", order: 4 },
    { name: "Presentation Decks", slug: "presentation-decks", description: "Investor pitch decks, keynote frameworks, and product launch slides.", icon: "Presentation", order: 5 },
    { name: "E-Books & Playbooks", slug: "ebooks-playbooks", description: "Practical engineering handbooks, UX guides, and launch playbooks.", icon: "BookOpen", order: 6 },
  ];

  const categoryMap = new Map();
  for (const cat of categoryDefs) {
    await categoriesCol.updateOne(
      { slug: cat.slug },
      {
        $setOnInsert: { createdAt: monthsAgo(5, 1) },
        $set: { ...cat, isActive: true, updatedAt: new Date() },
      },
      { upsert: true }
    );
    const saved = await categoriesCol.findOne({ slug: cat.slug });
    categoryMap.set(cat.slug, saved);
  }

  console.log("[Seed] Ensuring 18 realistic digital products + private storage files...");
  const sellerLookup = { seller1, seller2, seller3 };

  const productDefs = [
    {
      title: "Monolith Editorial SaaS Kit",
      cat: "website-templates",
      seller: "seller1",
      price: 49,
      discountPrice: 36,
      fileType: "ZIP",
      sizeLabel: "18.4 MB",
      thumb: "/assets/products/monolith-saas.svg",
      tags: ["saas", "nextjs", "tailwind", "landing page", "editorial"],
      software: ["Next.js", "Tailwind CSS", "Figma"],
      status: "approved",
      isFeatured: true,
      version: "1.2.0",
      updateHistory: [
        { version: "1.0.0", note: "Initial release with 14 responsive marketing & pricing pages.", updatedAt: monthsAgo(4, 5) },
        { version: "1.2.0", note: "Added Tailwind v4 token presets and 4 new changelog layouts.", updatedAt: monthsAgo(0, 6) },
      ],
      shortDescription: "High-converting daylight editorial SaaS template built with Next.js App Router and Tailwind v4.",
      fullDescription: "Monolith delivers 14 thoughtfully composed marketing, pricing, documentation, and changelog screens with crisp typographic hierarchy, responsive grid math, and WCAG-verified contrast. Includes full Figma source tokens and clean TypeScript components.",
      createdOffset: 4,
    },
    {
      title: "Cadence Design System v3",
      cat: "ui-kits",
      seller: "seller1",
      price: 68,
      discountPrice: 54,
      fileType: "FIG",
      sizeLabel: "42.0 MB",
      thumb: "/assets/products/cadence-ui.svg",
      tags: ["figma", "design system", "variables", "components", "ui kit"],
      software: ["Figma"],
      status: "approved",
      isFeatured: true,
      version: "3.0.0",
      shortDescription: "900+ auto-layout Figma components with multi-brand variables and accessible state specs.",
      fullDescription: "Built for fast-moving product teams, Cadence organizes forms, data tables, command palettes, charts, and navigation chrome into composable Figma variables. Switch radius, density, and brand accent colors in one click.",
      createdOffset: 5,
    },
    {
      title: "Relay Next.js + Express SaaS Starter",
      cat: "source-code",
      seller: "seller2",
      price: 79,
      discountPrice: 59,
      fileType: "ZIP",
      sizeLabel: "11.2 MB",
      thumb: "/assets/products/relay-starter.svg",
      tags: ["nextjs", "express", "mongodb", "auth", "boilerplate", "saas"],
      software: ["Next.js", "Node.js", "MongoDB"],
      status: "approved",
      isFeatured: true,
      version: "2.1.0",
      shortDescription: "Full-stack multi-role SaaS boilerplate with RBAC, payments, webhooks, and audit logs.",
      fullDescription: "Skip weeks of setup. Relay combines Next.js App Router, Express 5 modular services, MongoDB aggregation dashboards, JWT verification, file upload pipelines, and clean error boundaries so you can ship your product core on day one.",
      createdOffset: 4,
    },
    {
      title: "Meridian Vector Icon Foundry",
      cat: "graphics-vectors",
      seller: "seller3",
      price: 24,
      discountPrice: 18,
      fileType: "SVG",
      sizeLabel: "8.6 MB",
      thumb: "/assets/products/meridian-icons.svg",
      tags: ["icons", "svg", "vector", "minimal", "stroke"],
      software: ["Figma", "Illustrator", "React"],
      status: "approved",
      isFeatured: true,
      version: "1.4.0",
      shortDescription: "1,200 optical-grid 24px UI icons in thin, regular, and duotone variants plus React exports.",
      fullDescription: "Every glyph in Meridian is hand-balanced on a crisp 24x24 optical grid for razor clarity at 14px, 16px, and 24px. Ships as clean SVGs, an organized Figma library, and tree-shakable React icon components.",
      createdOffset: 3,
    },
    {
      title: "Series A Narrative Pitch Deck",
      cat: "presentation-decks",
      seller: "seller3",
      price: 35,
      discountPrice: 26,
      fileType: "PPTX",
      sizeLabel: "29.5 MB",
      thumb: "/assets/products/series-a-deck.svg",
      tags: ["pitch deck", "startup", "investor", "powerpoint", "keynote"],
      software: ["PowerPoint", "Keynote", "Figma"],
      status: "approved",
      isFeatured: true,
      version: "1.1.0",
      shortDescription: "48 modular investor slide layouts crafted for clarity across traction, cohort, and GTM stories.",
      fullDescription: "Designed around real VC memo structures, this 48-slide system pairs disciplined whitespace with editable revenue charts, market sizing matrices, roadmap timelines, and product mockup frames.",
      createdOffset: 3,
    },
    {
      title: "Practical Systems Design Field Guide",
      cat: "ebooks-playbooks",
      seller: "seller2",
      price: 29,
      discountPrice: 19,
      fileType: "PDF",
      sizeLabel: "14.8 MB",
      thumb: "/assets/products/systems-ebook.svg",
      tags: ["ebook", "architecture", "backend", "mongodb", "engineering"],
      software: ["PDF", "EPUB"],
      status: "approved",
      isFeatured: true,
      version: "1.0.0",
      shortDescription: "210-page illustrated engineering handbook covering indexing, caching, queues, and observability.",
      fullDescription: "Distilled from real production trade-offs, this guide walks through database modeling, MongoDB aggregation tuning, rate-limiting architectures, zero-downtime migrations, and practical interview case studies.",
      createdOffset: 2,
    },
    {
      title: "Atelier Portfolio Grid Template",
      cat: "website-templates",
      seller: "seller1",
      price: 39,
      discountPrice: null,
      fileType: "ZIP",
      sizeLabel: "9.4 MB",
      thumb: "/assets/products/atelier-portfolio.svg",
      tags: ["portfolio", "creative", "agency", "minimal", "nextjs"],
      software: ["Next.js", "Framer Motion"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Curated gallery template for independent designers, studios, and architects.",
      fullDescription: "Give your case studies museum-grade pacing with asymmetric spreads, keyboard-navigable galleries, smooth scroll reveals, and MDX-powered project write-ups.",
      createdOffset: 2,
    },
    {
      title: "Pulse Mobile Commerce UI Kit",
      cat: "ui-kits",
      seller: "seller1",
      price: 52,
      discountPrice: 39,
      fileType: "FIG",
      sizeLabel: "34.1 MB",
      thumb: "/assets/products/pulse-mobile.svg",
      tags: ["mobile", "ecommerce", "ios", "android", "figma"],
      software: ["Figma"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "85+ iOS and Android storefront screens covering discovery, cart, checkout, and order tracking.",
      fullDescription: "Designed for native ergonomics with bottom-sheet filters, sticky checkout summaries, gesture carousels, and clean empty/loading states ready for React Native or Flutter handoff.",
      createdOffset: 3,
    },
    {
      title: "Ledger Analytics API Micro-Kit",
      cat: "source-code",
      seller: "seller2",
      price: 45,
      discountPrice: null,
      fileType: "ZIP",
      sizeLabel: "6.8 MB",
      thumb: "/assets/products/ledger-api.svg",
      tags: ["api", "analytics", "express", "mongodb", "aggregation"],
      software: ["Node.js", "Express", "MongoDB"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Pre-built MongoDB aggregation pipelines for SaaS MRR, cohorts, churn, and revenue charts.",
      fullDescription: "Drop-in Express routers and tested MongoDB pipelines powering real-time KPI cards, multi-month cohort tables, and exportable CSV summaries with strict tenant isolation.",
      createdOffset: 1,
    },
    {
      title: "Kinetic Abstract Editorial Shapes",
      cat: "graphics-vectors",
      seller: "seller3",
      price: 22,
      discountPrice: 15,
      fileType: "PNG",
      sizeLabel: "58.2 MB",
      thumb: "/assets/products/kinetic-shapes.svg",
      tags: ["illustrations", "abstract", "3d", "hero", "backgrounds"],
      software: ["Figma", "Photoshop", "Canva"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "60 crisp 4K transparent editorial accents crafted for landing heroes and launch decks.",
      fullDescription: "Add tasteful studio polish without visual noise. Each transparent PNG and vector mask is color-graded in warm neutrals, vermilion, cobalt, and slate for clean daylight compositions.",
      createdOffset: 2,
    },
    {
      title: "Boardroom Quarterly Review Deck",
      cat: "presentation-decks",
      seller: "seller3",
      price: 32,
      discountPrice: null,
      fileType: "KEY",
      sizeLabel: "21.7 MB",
      thumb: "/assets/products/boardroom-deck.svg",
      tags: ["keynote", "quarterly", "kpi", "charts", "executive"],
      software: ["Keynote", "PowerPoint"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "36 executive-ready KPI, OKR, and roadmap review slides designed for effortless updates.",
      fullDescription: "Built for founders and product leads running crisp quarterly reviews. Clean typographic tables, RAG status matrices, and reusable chart masters keep slides legible at a glance.",
      createdOffset: 1,
    },
    {
      title: "UI Micro-Interactions Playbook",
      cat: "ebooks-playbooks",
      seller: "seller1",
      price: 25,
      discountPrice: 17,
      fileType: "PDF",
      sizeLabel: "19.3 MB",
      thumb: "/assets/products/motion-ebook.svg",
      tags: ["motion", "ux", "framer motion", "design", "ebook"],
      software: ["PDF", "Figma"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Illustrated guide to spring physics, viewport choreography, and accessible UI transitions.",
      fullDescription: "Learn how to time hover states, shared-element morphs, and skeleton reveals that elevate usability without slowing down real product workflows.",
      createdOffset: 1,
    },
    {
      title: "Foundry Docs & Changelog Site",
      cat: "website-templates",
      seller: "seller2",
      price: 38,
      discountPrice: 28,
      fileType: "ZIP",
      sizeLabel: "7.5 MB",
      thumb: "/assets/products/foundry-docs.svg",
      tags: ["docs", "mdx", "developer", "search", "nextjs"],
      software: ["Next.js", "MDX"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Lightning-fast developer documentation, API reference, and product changelog template.",
      fullDescription: "Features keyboard command search, copyable multi-language code blocks, sticky table of contents, and versioned release timelines engineered for legibility.",
      createdOffset: 0,
    },
    {
      title: "Fintech Web Dashboard Kit",
      cat: "ui-kits",
      seller: "seller1",
      price: 58,
      discountPrice: 44,
      fileType: "FIG",
      sizeLabel: "27.6 MB",
      thumb: "/assets/products/fintech-kit.svg",
      tags: ["fintech", "dashboard", "analytics", "tables", "figma"],
      software: ["Figma"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "70+ crisp financial operations, invoice reconciliation, and multi-currency ledger screens.",
      fullDescription: "Precision tabular numerals, accessible status chips, cashflow charts, and approval flows tailored for modern B2B treasury and billing products.",
      createdOffset: 0,
    },
    {
      title: "Auth & RBAC Security Checklist",
      cat: "ebooks-playbooks",
      seller: "seller2",
      price: 19,
      discountPrice: null,
      fileType: "PDF",
      sizeLabel: "5.2 MB",
      thumb: "/assets/products/security-ebook.svg",
      tags: ["security", "auth", "jwt", "rbac", "checklist"],
      software: ["PDF"],
      status: "approved",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Field-tested launch checklist for cookies, JWT rotation, CORS, file storage, and payment validation.",
      fullDescription: "Protect production apps from common pitfalls with step-by-step verification matrices covering privilege escalation, path traversal, webhook idempotency, and audit logging.",
      createdOffset: 0,
    },
    // Pending moderation queue items (Admin sees these immediately!)
    {
      title: "Horizon Real Estate Listing Theme",
      cat: "website-templates",
      seller: "seller3",
      price: 44,
      discountPrice: null,
      fileType: "ZIP",
      sizeLabel: "16.1 MB",
      thumb: "/assets/products/atelier-portfolio.svg",
      tags: ["real estate", "listings", "map", "template"],
      software: ["Next.js", "Tailwind CSS"],
      status: "pending",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Clean property discovery template with map search pins and booking inquiries.",
      fullDescription: "Submitted for initial review. Includes 10 property detail and agent directory layouts built on Next.js App Router with modular Tailwind components.",
      createdOffset: 0,
    },
    {
      title: "CLI Starter Kit for Node 24",
      cat: "source-code",
      seller: "seller2",
      price: 27,
      discountPrice: null,
      fileType: "ZIP",
      sizeLabel: "3.4 MB",
      thumb: "/assets/products/ledger-api.svg",
      tags: ["cli", "nodejs", "typescript", "tooling"],
      software: ["Node.js", "TypeScript"],
      status: "pending",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "Structured command-line tool scaffold with subcommands, prompts, and automated releases.",
      fullDescription: "A minimal zero-bloat CLI template targeting Node 24 ESM with built-in test runner examples and GitHub release scripts.",
      createdOffset: 0,
    },
    // Rejected sample item (demonstrates mandatory rejection reason visible to Seller!)
    {
      title: "Quick Social Story Pack",
      cat: "graphics-vectors",
      seller: "seller3",
      price: 15,
      discountPrice: null,
      fileType: "PNG",
      sizeLabel: "12.0 MB",
      thumb: "/assets/products/kinetic-shapes.svg",
      tags: ["social", "instagram", "stories"],
      software: ["Canva"],
      status: "rejected",
      rejectionReason: "Preview images are missing editable source frame examples and license summary. Please attach complete previews and resubmit.",
      isFeatured: false,
      version: "1.0.0",
      shortDescription: "20 quick launch story graphics formatted for Instagram and X announcements.",
      fullDescription: "Compact pack of vertical social frames for startup launches and feature announcements.",
      createdOffset: 1,
    },
  ];

  const productDocs = [];
  for (const def of productDefs) {
    const slug = slugify(def.title);
    const cat = categoryMap.get(def.cat);
    const seller = sellerLookup[def.seller];
    let existing = await productsCol.findOne({ slug });

    if (!existing) {
      const storageKey = `seed-${slug}.${def.fileType.toLowerCase()}`;
      const { sizeBytes } = writeSampleAssetFile(storageKey, def.title, def.fileType, def.version);
      const createdAt = monthsAgo(def.createdOffset, Math.floor(Math.random() * 18) + 3);
      const doc = {
        title: def.title,
        slug,
        shortDescription: def.shortDescription,
        fullDescription: def.fullDescription,
        categoryId: String(cat._id),
        categoryName: cat.name,
        sellerId: String(seller._id),
        sellerName: seller.sellerProfile?.storeName || seller.name,
        sellerVerified: seller.sellerProfile?.verificationStatus === "approved",
        thumbnailUrl: def.thumb,
        previewImages: [def.thumb],
        price: def.price,
        discountPrice: def.discountPrice,
        effectivePrice: def.discountPrice ?? def.price,
        fileType: def.fileType,
        fileSize: def.sizeLabel,
        fileSizeBytes: sizeBytes,
        storageKey,
        originalFileName: `${slug}-v${def.version}.${def.fileType.toLowerCase()}`,
        tags: def.tags,
        software: def.software,
        status: def.status,
        rejectionReason: def.rejectionReason || "",
        totalSales: 0,
        ratingAvg: 0,
        ratingCount: 0,
        isFeatured: Boolean(def.isFeatured),
        version: def.version,
        updateHistory:
          def.updateHistory || [{ version: def.version, note: "Initial marketplace release.", updatedAt: createdAt }],
        lastUpdatedAt: def.updateHistory?.[def.updateHistory.length - 1]?.updatedAt || createdAt,
        createdAt,
        updatedAt: createdAt,
      };
      const res = await productsCol.insertOne(doc);
      existing = { ...doc, _id: res.insertedId };
    }
    productDocs.push(existing);
  }

  const bySlug = new Map(productDocs.map((p) => [p.slug, p]));

  // Seed historical orders & payments spanning 6 months (idempotent by orderNumber)
  console.log("[Seed] Seeding orders & payments across 6 months for live charts...");
  const seedOrders = [
    { orderNumber: "PM-SEED-001", buyer: buyer1, slugs: ["monolith-editorial-saas-kit"], offset: 5, day: 11, status: "paid", purchasedVersion: "1.0.0" },
    { orderNumber: "PM-SEED-002", buyer: buyer2, slugs: ["cadence-design-system-v3"], offset: 5, day: 21, status: "paid" },
    { orderNumber: "PM-SEED-003", buyer: buyer1, slugs: ["relay-next-js-express-saas-starter"], offset: 4, day: 10, status: "paid" },
    { orderNumber: "PM-SEED-004", buyer: buyer2, slugs: ["meridian-vector-icon-foundry", "series-a-narrative-pitch-deck"], offset: 4, day: 18, status: "paid" },
    { orderNumber: "PM-SEED-005", buyer: buyer1, slugs: ["practical-systems-design-field-guide"], offset: 3, day: 7, status: "paid" },
    { orderNumber: "PM-SEED-006", buyer: buyer2, slugs: ["monolith-editorial-saas-kit", "pulse-mobile-commerce-ui-kit"], offset: 3, day: 22, status: "paid", purchasedVersion: "1.0.0" },
    { orderNumber: "PM-SEED-007", buyer: buyer1, slugs: ["cadence-design-system-v3", "meridian-vector-icon-foundry"], offset: 2, day: 9, status: "paid" },
    { orderNumber: "PM-SEED-008", buyer: buyer2, slugs: ["relay-next-js-express-saas-starter"], offset: 2, day: 19, status: "paid" },
    { orderNumber: "PM-SEED-009", buyer: buyer1, slugs: ["series-a-narrative-pitch-deck"], offset: 1, day: 5, status: "paid" },
    { orderNumber: "PM-SEED-010", buyer: buyer2, slugs: ["ledger-analytics-api-micro-kit", "boardroom-quarterly-review-deck"], offset: 1, day: 14, status: "paid" },
    { orderNumber: "PM-SEED-011", buyer: buyer1, slugs: ["foundry-docs-changelog-site", "fintech-web-dashboard-kit"], offset: 0, day: 4, status: "paid" },
    { orderNumber: "PM-SEED-012", buyer: buyer2, slugs: ["kinetic-abstract-editorial-shapes", "ui-micro-interactions-playbook"], offset: 0, day: 9, status: "paid" },
    { orderNumber: "PM-SEED-013", buyer: buyer1, slugs: ["atelier-portfolio-grid-template"], offset: 0, day: 12, status: "pending" },
    { orderNumber: "PM-SEED-014", buyer: buyer2, slugs: ["auth-rbac-security-checklist"], offset: 0, day: 13, status: "failed" },
  ];

  const salesCountMap = new Map();

  for (const so of seedOrders) {
    const exists = await ordersCol.findOne({ orderNumber: so.orderNumber });
    const createdAt = monthsAgo(so.offset, so.day);
    const items = so.slugs
      .map((s) => bySlug.get(slugify(s)) || bySlug.get(s))
      .filter(Boolean)
      .map((p) => {
        const unitPrice = roundMoney(p.price);
        const gross = roundMoney(p.discountPrice ?? p.price);
        const commission = roundMoney(gross * 0.1);
        const net = roundMoney(gross - commission);
        if (so.status === "paid") {
          salesCountMap.set(String(p._id), (salesCountMap.get(String(p._id)) || 0) + 1);
        }
        return {
          productId: String(p._id),
          title: p.title,
          slug: p.slug,
          thumbnailUrl: p.thumbnailUrl,
          categoryName: p.categoryName,
          fileType: p.fileType,
          sellerId: String(p.sellerId),
          sellerName: p.sellerName,
          unitPrice,
          discountPrice: p.discountPrice ?? null,
          quantity: 1,
          grossAmount: gross,
          commissionAmount: commission,
          netAmount: net,
          purchasedVersion: so.purchasedVersion || p.version || "1.0.0",
          lastDownloadedAt: so.status === "paid" ? new Date(createdAt.getTime() + 3600 * 1000) : null,
          downloadCount: so.status === "paid" ? 1 : 0,
        };
      });

    if (!exists && items.length > 0) {
      const subtotal = roundMoney(items.reduce((acc, i) => acc + i.unitPrice, 0));
      const finalAmount = roundMoney(items.reduce((acc, i) => acc + i.grossAmount, 0));
      const discountAmount = roundMoney(subtotal - finalAmount);
      const tranId = `TXN-${so.orderNumber}`;

      const orderRes = await ordersCol.insertOne({
        orderNumber: so.orderNumber,
        buyerId: String(so.buyer._id),
        buyerEmail: so.buyer.email,
        buyerName: so.buyer.name,
        items,
        subtotal,
        productDiscountAmount: discountAmount,
        couponCode: null,
        couponDiscountAmount: 0,
        discountAmount,
        finalAmount,
        currency: "USD",
        paymentGateway: "stripe",
        orderStatus: so.status,
        paymentStatus: so.status,
        paymentRef: tranId,
        createdAt,
        updatedAt: createdAt,
      });

      await paymentsCol.insertOne({
        transactionId: tranId,
        orderId: String(orderRes.insertedId),
        orderNumber: so.orderNumber,
        buyerId: String(so.buyer._id),
        buyerEmail: so.buyer.email,
        gateway: "stripe",
        amount: finalAmount,
        currency: "USD",
        status: so.status,
        gatewaySessionId: `cs_test_seed_${crypto.randomBytes(6).toString("hex")}`,
        validationMeta:
          so.status === "paid"
            ? {
                stripeSessionId: `cs_test_seed_${so.orderNumber}`,
                paymentIntentId: `pi_seed_${so.orderNumber}`,
                paymentStatus: "paid",
                currency: "USD",
                amountVerified: finalAmount,
                mode: "payment",
              }
            : {},
        validatedAt: so.status === "paid" ? createdAt : null,
        createdAt,
        updatedAt: createdAt,
      });
    }
  }

  // Update realistic totalSales boosts on approved products based on seeded paid orders
  for (const prod of productDocs) {
    if (prod.status === "approved" && (prod.totalSales || 0) === 0) {
      const baseSales = salesCountMap.get(String(prod._id)) || 0;
      if (baseSales > 0) {
        await productsCol.updateOne({ _id: prod._id }, { $set: { totalSales: baseSales } });
      }
    }
  }

  console.log("[Seed] Seeding 6 genuine verified-buyer reviews...");
  const reviewDefs = [
    {
      buyer: buyer1,
      productSlug: "monolith-editorial-saas-kit",
      rating: 5,
      comment: "Best daylight editorial SaaS layout I have purchased this year. Clean Tailwind v4 tokens saved our launch team a full week.",
      offset: 3,
    },
    {
      buyer: buyer2,
      productSlug: "cadence-design-system-v3",
      rating: 5,
      comment: "Figma variables and auto-layout rules are remarkably disciplined. Swapping our brand color took less than five minutes.",
      offset: 2,
    },
    {
      buyer: buyer1,
      productSlug: "relay-next-js-express-saas-starter",
      rating: 5,
      comment: "Clean modular Express 5 structure with zero fluff. Authentication and MongoDB aggregations worked right out of the box.",
      offset: 2,
    },
    {
      buyer: buyer2,
      productSlug: "series-a-narrative-pitch-deck",
      rating: 4,
      comment: "Structured exactly how investors read memos. Our seed update deck felt sharper immediately after dropping in our metrics.",
      offset: 1,
    },
    {
      buyer: buyer1,
      productSlug: "meridian-vector-icon-foundry",
      rating: 5,
      comment: "Consistent stroke weights at 16px and 24px. The tree-shakable React components are a huge quality-of-life bonus.",
      offset: 1,
    },
    {
      buyer: buyer2,
      productSlug: "pulse-mobile-commerce-ui-kit",
      rating: 4,
      comment: "Thoughtful checkout and filter bottom sheets that translate naturally to React Native without awkward desktop compromises.",
      offset: 0,
    },
  ];

  for (const r of reviewDefs) {
    const prod = bySlug.get(slugify(r.productSlug)) || bySlug.get(r.productSlug);
    if (!prod) continue;
    const paidOrder = await ordersCol.findOne({
      buyerId: String(r.buyer._id),
      paymentStatus: "paid",
      "items.productId": String(prod._id),
    });
    if (!paidOrder) continue;

    await reviewsCol.updateOne(
      { productId: String(prod._id), buyerId: String(r.buyer._id) },
      {
        $setOnInsert: {
          productId: String(prod._id),
          productTitle: prod.title,
          productSlug: prod.slug,
          productThumbnail: prod.thumbnailUrl,
          buyerId: String(r.buyer._id),
          buyerName: r.buyer.name,
          buyerImage: r.buyer.image || "",
          sellerId: String(prod.sellerId),
          orderId: String(paidOrder._id),
          rating: r.rating,
          comment: r.comment,
          createdAt: monthsAgo(r.offset, 15),
          updatedAt: monthsAgo(r.offset, 15),
        },
      },
      { upsert: true }
    );
  }

  // Recalculate product ratings using MongoDB aggregation
  const ratingAgg = await reviewsCol
    .aggregate([
      { $group: { _id: "$productId", avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ])
    .toArray();
  for (const ra of ratingAgg) {
    await productsCol.updateOne(
      { _id: new ObjectId(ra._id) },
      { $set: { ratingAvg: roundMoney(ra.avg), ratingCount: ra.count } }
    );
  }

  console.log("\n[Seed] Complete! Seeded accounts:");
  console.log(`  Admin:  ${env.SEED_ADMIN_EMAIL}`);
  console.log(`  Seller: farhana@pixelmart.dev (Verified Studio)`);
  console.log(`  Seller: arif@pixelmart.dev (Verified Studio)`);
  console.log(`  Seller: nadia@pixelmart.dev (Verification Pending)`);
  console.log(`  Buyer:  tanvir@pixelmart.dev`);
  console.log(`  Buyer:  sadia@pixelmart.dev (Seller Application Pending)`);
  console.log("  Coupons: WELCOME15, STUDIO10");

  await closeDB();
}

seed().catch(async (err) => {
  console.error("[Seed Error]", err);
  await closeDB();
  process.exit(1);
});

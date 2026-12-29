const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const dotenv = require("dotenv");
const path = require("path");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const mongoSanitize = require("express-mongo-sanitize");
const hpp = require("hpp");
const cookieParser = require("cookie-parser");

dotenv.config();

const app = express();

// ── Security Middleware ──
// Parse cookies
app.use(cookieParser());

// Set security HTTP headers
app.use(helmet());

// Rate limiting: Prevent brute-force & DDoS attacks
const limiter = rateLimit({
  max: 500, // Limit each IP to 500 requests per 15 mins (adjustable for dev)
  windowMs: 15 * 60 * 1000,
  message: "Too many requests from this IP, please try again later.",
});
app.use("/api", limiter);

// Restrict CORS to frontend origin
app.use(
  cors({
    origin: [
      process.env.FRONTEND_URL,
      "http://localhost:5173",
      "http://localhost:5174",
      "https://placementportal-frontend.vercel.app",
      "https://airwenders.vercel.app"
    ].filter(Boolean), // Allow FRONTEND_URL, localhost, or deployed frontends
    credentials: true,
  })
);

// Body parser, reading data from body into req.body, with a size limit
app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: true, limit: "10kb" }));

// Data sanitization against NoSQL query injection
app.use(mongoSanitize());

// Prevent HTTP Parameter Pollution
app.use(hpp());

// Serve uploaded files statically
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// ── ENV ──
const PORT = process.env.PORT || 3001;
const MONGO_URI = process.env.MONGO_URI;

// ── Health Check (Accessible even if DB is disconnected) ──
app.get("/", (req, res) => {
  const dbStatus = mongoose.connection.readyState === 1 ? "connected" : "disconnected";
  res.json({
    message: "Placement Portal API is running",
    database: dbStatus,
  });
});

// ── Database Connection Middleware (For Serverless & API routes) ──
app.use("/api", async (req, res, next) => {
  if (!MONGO_URI) {
    console.error("❌ FATAL ERROR: MONGO_URI is not defined in environment variables!");
    return res.status(500).json({ message: "Server Configuration Error: Missing MONGO_URI" });
  }
  
  if (mongoose.connection.readyState !== 1 && mongoose.connection.readyState !== 2) {
    try {
      await mongoose.connect(MONGO_URI, {
        serverSelectionTimeoutMS: 5000,
      });
      console.log("✅ MongoDB Connected (Serverless Middleware)");
    } catch (err) {
      console.error("❌ MongoDB Connection Error:", err.message);
      return res.status(500).json({
        message: "Database connection failed. Please check your MONGO_URI and MongoDB Atlas Network Access (IP Whitelist).",
        error: err.message,
      });
    }
  }
  next();
});

// ── Routes ──
const authRoutes = require("./routes/authRoutes");
const jobRoutes = require("./routes/jobRoutes");
const applicationRoutes = require("./routes/applicationRoutes");
const companyRoutes = require("./routes/companyRoutes");
const adminRoutes = require("./routes/adminRoutes");
const notificationRoutes = require("./routes/notificationRoutes");

app.use("/api/auth", authRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/applications", applicationRoutes);
app.use("/api/companies", companyRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/notifications", notificationRoutes);

// ── Global Error Handler ──
app.use((err, req, res, next) => {
  console.error("Error:", err.message);

  // Multer errors
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ message: "File too large. Maximum size is 5MB" });
  }

  res.status(err.status || 500).json({
    message: err.message || "Internal server error",
  });
});

// Start server only if not running on Vercel
if (!process.env.VERCEL) {
  // Start Express first — don't block on DB
  app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
  });

  // Attempt DB connection in background (non-blocking)
  if (MONGO_URI) {
    (async () => {
      try {
        // Pre-check SRV DNS only for Atlas clusters (mongodb+srv://)
        if (MONGO_URI.startsWith("mongodb+srv://")) {
          const dns = require("dns");
          const parsed = new URL(MONGO_URI.replace("mongodb+srv://", "https://"));
          await new Promise((resolve, reject) => {
            dns.resolveSrv(`_mongodb._tcp.${parsed.hostname}`, (err) => {
              if (err) reject(new Error(`DNS lookup failed for ${parsed.hostname}: ${err.code}`));
              else resolve();
            });
          });
        }

        await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
        console.log("✅ MongoDB Connected");
      } catch (err) {
        console.error("❌ MongoDB Connection Error:", err.message);
        console.error("⚠️  Server is running but database is unavailable. API requests requiring DB will fail.");
      }
    })();
  } else {
    console.warn("⚠️  MONGO_URI not set. Server running without database.");
  }
}

// Export the app for Vercel serverless function
module.exports = app;

// Gracefully handle unhandled promise rejections
process.on("unhandledRejection", (err) => {
  console.error("❌ UNHANDLED REJECTION:", err.message);
  process.exit(1);
});

const mongoose = require("mongoose");

/**
 * Middleware that checks if MongoDB is connected.
 * If not, returns an appropriate response instead of crashing.
 * GET requests return empty arrays; POST/PUT return 503.
 */
function requireDb(req, res, next) {
  if (mongoose.connection.readyState !== 1) {
    if (req.method === "GET") {
      // Single-object endpoints expect an object, list endpoints expect [].
      if (req.baseUrl === "/api/stats" || req.path.startsWith("/stats")) {
        return res.json({});
      }
      return res.json([]);
    }
    return res.status(503).json({
      error: "Database not connected",
      hint: "Start MongoDB or set MONGODB_URI in .env to a MongoDB Atlas connection string",
    });
  }
  next();
}

module.exports = { requireDb };

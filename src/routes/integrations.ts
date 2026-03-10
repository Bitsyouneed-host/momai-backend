import express from "express";
import { authenticate } from "../middleware/auth";
import config from "../config/env";

const router = express.Router();

// Google OAuth Configuration
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_CLIENT_ID = config.google?.clientId || "";
const GOOGLE_CLIENT_SECRET = config.google?.clientSecret || "";

// Type for Google token response
interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

// Exchange authorization code for tokens
router.post("/google/token", authenticate, async (req, res) => {
  try {
    const { code, redirectUri } = req.body;

    if (!code || !redirectUri) {
      return res.status(400).json({
        success: false,
        message: "Missing code or redirectUri",
      });
    }

    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });

    const data = (await response.json()) as GoogleTokenResponse;

    if (!response.ok) {
      return res.status(400).json({
        success: false,
        message: data.error_description || "Token exchange failed",
      });
    }

    res.json({
      success: true,
      data: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
      },
    });
  } catch (error) {
    console.error("Google token exchange error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to exchange token",
    });
  }
});

// Refresh access token
router.post("/google/refresh", authenticate, async (req, res) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return res.status(400).json({
        success: false,
        message: "Missing refresh token",
      });
    }

    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        grant_type: "refresh_token",
      }),
    });

    const data = (await response.json()) as GoogleTokenResponse;

    if (!response.ok) {
      return res.status(400).json({
        success: false,
        message: data.error_description || "Token refresh failed",
      });
    }

    res.json({
      success: true,
      data: {
        accessToken: data.access_token,
      },
    });
  } catch (error) {
    console.error("Google token refresh error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to refresh token",
    });
  }
});

// Revoke token (disconnect)
router.post("/google/revoke", authenticate, async (req, res) => {
  try {
    // Optionally revoke the token with Google
    // For now, just acknowledge the request
    res.json({
      success: true,
      message: "Disconnected from Google Calendar",
    });
  } catch (error) {
    console.error("Google revoke error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to revoke token",
    });
  }
});

export default router;

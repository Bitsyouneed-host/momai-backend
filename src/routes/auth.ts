import express, { Request, Response } from "express";
import { body } from "express-validator";
import crypto from "crypto";
import { authenticator } from "otplib";
import * as QRCode from "qrcode";
import User, { WalletProvider } from "../models/User";
import { generateTokens, verifyToken } from "../utils/jwt";
import {
  generateWallet,
  generateWalletSync,
  getUserWalletAddress,
} from "../utils/wallet";
import { validate } from "../middleware/validation";
import { authenticate } from "../middleware/auth";
import { sendSMS } from "../services/twilio";
import {
  grantLaunchPromo,
  isTokenConfigured,
  getLaunchPromoConfig,
  autoApproveEscrowForEmailUser,
  isEscrowConfigured,
} from "../services/momaiToken";
import {
  sendNewLoginNotification,
  sendWalletConnectedNotification,
  LoginNotificationData,
} from "../services/notification";

// Use authenticator for 2FA (TOTP)
const otp = authenticator;

const router = express.Router();

// Helper function to extract device/login info from request
function extractLoginData(req: Request): LoginNotificationData {
  const userAgent = req.get("User-Agent") || "";
  const ipAddress = (req.get("X-Forwarded-For") || req.ip || "")
    .split(",")[0]
    .trim();

  // Parse user agent to get device info
  let deviceType = "Unknown";
  let deviceName = "Unknown device";

  if (userAgent.includes("iPhone")) {
    deviceType = "iPhone";
    deviceName = "iPhone";
  } else if (userAgent.includes("iPad")) {
    deviceType = "iPad";
    deviceName = "iPad";
  } else if (userAgent.includes("Android")) {
    deviceType = "Android";
    deviceName = "Android device";
  } else if (userAgent.includes("Mac")) {
    deviceType = "Mac";
    deviceName = "Mac";
  } else if (userAgent.includes("Windows")) {
    deviceType = "Windows";
    deviceName = "Windows PC";
  } else if (userAgent.includes("Linux")) {
    deviceType = "Linux";
    deviceName = "Linux device";
  }

  // Add app name if present
  if (userAgent.includes("MOM_AI") || userAgent.includes("MOMAI")) {
    deviceName = `MOM AI on ${deviceName}`;
  }

  return {
    deviceType,
    deviceName,
    ipAddress: ipAddress || undefined,
    // Location would require a geolocation service - skip for now
  };
}

// ==================== WALLET-BASED AUTHENTICATION ====================

// Register with wallet address (no password needed)
router.post(
  "/wallet/register",
  [
    body("walletAddress")
      .matches(/^0x[a-fA-F0-9]{40}$/)
      .withMessage("Please enter a valid wallet address"),
    body("firstName").trim().notEmpty().withMessage("First name is required"),
    body("lastName").trim().notEmpty().withMessage("Last name is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { walletAddress, firstName, lastName } = req.body;
      const normalizedAddress = walletAddress.toLowerCase();

      // Check if wallet already registered
      const existingUser = await User.findOne({
        walletAddress: normalizedAddress,
      });
      if (existingUser) {
        res.status(400).json({
          success: false,
          message: "Wallet already registered",
        });
        return;
      }

      const user = new User({
        authMethod: "wallet",
        walletAddress: normalizedAddress,
        firstName,
        lastName,
      });

      const tokens = generateTokens(user._id.toString());
      user.refreshToken = tokens.refreshToken;

      await user.save();

      // Note: Free tokens are granted AFTER email verification in /wallet/trial/verify-code

      res.status(201).json({
        success: true,
        message: "Registration successful",
        data: {
          user: {
            id: user._id,
            walletAddress: user.walletAddress,
            firstName: user.firstName,
            lastName: user.lastName,
            authMethod: user.authMethod,
          },
          ...tokens,
        },
      });
    } catch (error) {
      console.error("Wallet registration error:", error);
      res.status(500).json({
        success: false,
        message: "Error creating user",
      });
    }
  },
);

// Login with wallet address (creates account if doesn't exist)
router.post(
  "/wallet/login",
  [
    body("walletAddress")
      .matches(/^0x[a-fA-F0-9]{40}$/)
      .withMessage("Please enter a valid wallet address"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { walletAddress, firstName, lastName } = req.body;
      const normalizedAddress = walletAddress.toLowerCase();

      let user = await User.findOne({ walletAddress: normalizedAddress });
      let isNewUser = false;

      // Auto-create user if doesn't exist
      if (!user) {
        isNewUser = true;
        user = new User({
          authMethod: "wallet",
          walletAddress: normalizedAddress,
          firstName: firstName || "Wallet",
          lastName: lastName || "User",
        });
      }

      if (!user.isActive) {
        res.status(401).json({
          success: false,
          message: "Account is deactivated",
        });
        return;
      }

      const tokens = generateTokens(user._id.toString());
      user.refreshToken = tokens.refreshToken;
      await user.save();

      // Note: Free tokens are granted AFTER email verification in /wallet/trial/verify-code

      // Send login notification (don't await - fire and forget)
      if (!isNewUser && user.deviceTokens && user.deviceTokens.length > 0) {
        const loginData = extractLoginData(req);
        sendNewLoginNotification(user, loginData).catch((err) =>
          console.error("Failed to send login notification:", err),
        );
      }

      // Send wallet connected notification for new users
      if (isNewUser && user.walletAddress) {
        sendWalletConnectedNotification(user, user.walletAddress).catch((err) =>
          console.error("Failed to send wallet connected notification:", err),
        );
      }

      res.json({
        success: true,
        message: isNewUser
          ? "Account created and logged in"
          : "Login successful",
        data: {
          user: {
            id: user._id,
            walletAddress: user.walletAddress,
            firstName: user.firstName,
            lastName: user.lastName,
            authMethod: user.authMethod,
            email: user.email,
            phone: user.phone,
          },
          isNewUser,
          ...tokens,
        },
      });
    } catch (error) {
      console.error("Wallet login error:", error);
      res.status(500).json({
        success: false,
        message: "Error logging in",
      });
    }
  },
);

// Link email to wallet account (optional, for recovery)
router.post(
  "/wallet/link-email",
  authenticate,
  [body("email").isEmail().withMessage("Please enter a valid email"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email } = req.body;
      const user = req.user!;

      if (user.authMethod !== "wallet") {
        res.status(400).json({
          success: false,
          message: "This endpoint is only for wallet-based accounts",
        });
        return;
      }

      // Check if email already in use
      const existingUser = await User.findOne({ email: email.toLowerCase() });
      if (existingUser && existingUser._id.toString() !== user._id.toString()) {
        res.status(400).json({
          success: false,
          message: "Email already in use by another account",
        });
        return;
      }

      user.email = email.toLowerCase();
      await user.save();

      res.json({
        success: true,
        message: "Email linked successfully",
        data: {
          user: {
            id: user._id,
            walletAddress: user.walletAddress,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
          },
        },
      });
    } catch (error) {
      console.error("Link email error:", error);
      res.status(500).json({
        success: false,
        message: "Error linking email",
      });
    }
  },
);

// ==================== TRIAL EMAIL VERIFICATION (for all users) ====================

// Send verification code to email for users to access trial
router.post(
  "/wallet/trial/send-code",
  authenticate,
  [
    body("email")
      .optional()
      .isEmail()
      .withMessage("Please enter a valid email"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user!;

      // For email-based users, use their registered email by default
      // For wallet users, they must provide an email
      let email = req.body.email;

      if (!email && user.authMethod === "email" && user.email) {
        email = user.email;
      }

      if (!email) {
        res.status(400).json({
          success: false,
          message: "Email is required",
        });
        return;
      }

      // Check if already verified
      if (user.trialEmailVerification?.verified) {
        res.json({
          success: true,
          message: "Email already verified",
          data: {
            alreadyVerified: true,
            email: user.trialEmailVerification.email,
          },
        });
        return;
      }

      // Check if email is already used for trial verification by another user
      const existingTrialUser = await User.findOne({
        "trialEmailVerification.email": email.toLowerCase(),
        "trialEmailVerification.verified": true,
        _id: { $ne: user._id },
      });

      if (existingTrialUser) {
        res.status(400).json({
          success: false,
          message: "This email is already used for another trial account",
        });
        return;
      }

      // Generate 6-digit verification code
      const verificationCode = Math.floor(
        100000 + Math.random() * 900000,
      ).toString();

      // Hash the code before storing
      const hashedCode = crypto
        .createHash("sha256")
        .update(verificationCode)
        .digest("hex");

      // Store the verification data
      user.trialEmailVerification = {
        email: email.toLowerCase(),
        code: hashedCode,
        codeExpiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
        verified: false,
      };
      await user.save();

      // Send verification email
      try {
        const { sendTrialVerificationEmail } =
          await import("../services/email");
        await sendTrialVerificationEmail(email, verificationCode);
      } catch (emailError) {
        console.error("Failed to send verification email:", emailError);
        // If email service isn't set up, still return success for testing
        // In production, you'd want to fail here
        console.log(
          `[DEV] Verification code for ${email}: ${verificationCode}`,
        );
      }

      res.json({
        success: true,
        message: "Verification code sent to your email",
        data: {
          email: email.toLowerCase(),
          expiresIn: 600, // 10 minutes in seconds
        },
      });
    } catch (error) {
      console.error("Send trial verification code error:", error);
      res.status(500).json({
        success: false,
        message: "Error sending verification code",
      });
    }
  },
);

// Verify email code for users to access trial
router.post(
  "/wallet/trial/verify-code",
  authenticate,
  [
    body("email")
      .optional()
      .isEmail()
      .withMessage("Please enter a valid email"),
    body("code")
      .isLength({ min: 6, max: 6 })
      .withMessage("Invalid code format"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { code } = req.body;
      let email = req.body.email;

      const user = await User.findById(req.user!._id).select(
        "+trialEmailVerification.code",
      );

      // For email-based users, use their registered email if not provided
      if (!email && user?.authMethod === "email" && user?.email) {
        email = user.email;
      }

      // Or use the email they sent the code to
      if (!email && user?.trialEmailVerification?.email) {
        email = user.trialEmailVerification.email;
      }

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Check if already verified
      if (user.trialEmailVerification?.verified) {
        res.json({
          success: true,
          message: "Email already verified",
          data: {
            alreadyVerified: true,
            email: user.trialEmailVerification.email,
          },
        });
        return;
      }

      // Check if verification was initiated
      if (!user.trialEmailVerification?.code) {
        res.status(400).json({
          success: false,
          message: "Please request a verification code first",
        });
        return;
      }

      // Check if email matches
      if (user.trialEmailVerification.email !== email.toLowerCase()) {
        res.status(400).json({
          success: false,
          message: "Email does not match the one we sent the code to",
        });
        return;
      }

      // Check if code expired
      if (
        user.trialEmailVerification.codeExpiresAt &&
        new Date() > user.trialEmailVerification.codeExpiresAt
      ) {
        res.status(400).json({
          success: false,
          message: "Verification code has expired. Please request a new one.",
        });
        return;
      }

      // Verify the code
      const hashedCode = crypto.createHash("sha256").update(code).digest("hex");

      if (hashedCode !== user.trialEmailVerification.code) {
        res.status(400).json({
          success: false,
          message: "Invalid verification code",
        });
        return;
      }

      // Mark as verified
      user.trialEmailVerification.verified = true;
      user.trialEmailVerification.verifiedAt = new Date();
      user.trialEmailVerification.code = undefined; // Clear the code
      user.trialEmailVerification.codeExpiresAt = undefined;

      // Also save this email to the user's profile if they don't have one
      if (!user.email) {
        user.email = user.trialEmailVerification.email;
      }

      await user.save();

      // Grant free tokens after email verification (if not already granted)
      let freeTokenResult = {
        success: false,
        tokensGranted: 0,
        gasSent: "",
        usdtSent: "",
        tokenTxHash: "",
        gasTxHash: "",
        usdtTxHash: "",
      };
      if (!user.freeTokenGranted) {
        const walletAddress = getUserWalletAddress(user);
        if (walletAddress && isTokenConfigured()) {
          try {
            const promoUsersCount = await User.countDocuments({
              freeTokenGranted: true,
            });
            const promoConfig = getLaunchPromoConfig();
            console.log(
              `Granting launch promo after email verification for ${walletAddress}, ${promoUsersCount}/${promoConfig.maxUsers} promo users`,
            );

            const result = await grantLaunchPromo(
              walletAddress,
              promoUsersCount,
            );

            if (result.success) {
              user.freeTokenGranted = true;
              await user.save();
              freeTokenResult = {
                success: true,
                tokensGranted: result.tokensGranted || 0,
                gasSent: result.gasSent || "",
                usdtSent: result.usdtSent || "",
                tokenTxHash: result.tokenTxHash || "",
                gasTxHash: result.gasTxHash || "",
                usdtTxHash: result.usdtTxHash || "",
              };
              console.log(
                `Launch promo granted after email verification: ${result.tokensGranted} tokens + ${result.gasSent || "no"} gas`,
              );

              // Auto-approve escrow contract for email users so they don't have to do it manually
              // Need to refetch user with encrypted private key since it has select: false
              if (isEscrowConfigured()) {
                const userWithKey = await User.findById(user._id).select(
                  "+generatedWallet.encryptedPrivateKey",
                );
                if (userWithKey?.generatedWallet?.encryptedPrivateKey) {
                  console.log(`[Auth] Auto-approving escrow for user ${walletAddress}`);
                  // Fire and forget - don't block the response
                  autoApproveEscrowForEmailUser(
                    walletAddress,
                    userWithKey.generatedWallet.encryptedPrivateKey,
                  ).then((approveResult) => {
                    if (approveResult.success) {
                      console.log(`[Auth] Auto-approve successful for ${walletAddress}: ${approveResult.txHash}`);
                    } else {
                      console.log(`[Auth] Auto-approve skipped/failed for ${walletAddress}: ${approveResult.error}`);
                    }
                  }).catch((err) => {
                    console.error(`[Auth] Auto-approve error for ${walletAddress}:`, err);
                  });
                }
              }
            }
          } catch (tokenError) {
            console.error(
              "Failed to grant tokens after email verification:",
              tokenError,
            );
          }
        }
      }

      res.json({
        success: true,
        message:
          "Email verified successfully! You can now use your free trial.",
        data: {
          verified: true,
          email: user.trialEmailVerification.email,
          freeTokenGranted: freeTokenResult.success,
          tokensGranted: freeTokenResult.tokensGranted,
          gasSent: freeTokenResult.gasSent,
          usdtSent: freeTokenResult.usdtSent,
          tokenTxHash: freeTokenResult.tokenTxHash,
          gasTxHash: freeTokenResult.gasTxHash,
          usdtTxHash: freeTokenResult.usdtTxHash,
        },
      });
    } catch (error) {
      console.error("Verify trial email error:", error);
      res.status(500).json({
        success: false,
        message: "Error verifying email",
      });
    }
  },
);

// Check trial email verification status
router.get(
  "/wallet/trial/status",
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user!;

      // Subscribers don't need trial verification
      if (
        user.subscription?.tier !== "free" &&
        user.subscription?.status === "active"
      ) {
        res.json({
          success: true,
          data: {
            requiresVerification: false,
            reason: "subscriber",
          },
        });
        return;
      }

      // All users (wallet and email) need to verify email for trial
      res.json({
        success: true,
        data: {
          requiresVerification: !user.trialEmailVerification?.verified,
          verified: user.trialEmailVerification?.verified || false,
          email: user.trialEmailVerification?.email || user.email,
        },
      });
    } catch (error) {
      console.error("Check trial status error:", error);
      res.status(500).json({
        success: false,
        message: "Error checking trial status",
      });
    }
  },
);

// ==================== PASSWORDLESS EMAIL AUTHENTICATION ====================

// Send verification code to email (works for both new and existing users)
router.post(
  "/email/send-code",
  [body("email").isEmail().withMessage("Please enter a valid email"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email } = req.body;
      const normalizedEmail = email.toLowerCase().trim();

      // Check rate limiting - max 3 codes per email per hour
      const existingUser = await User.findOne({
        email: normalizedEmail,
      }).select(
        "+emailVerification.code +emailVerification.codeExpiresAt +emailVerification.lastAttemptAt",
      );

      // Rate limit check
      if (existingUser?.emailVerification?.lastAttemptAt) {
        const lastAttempt = new Date(
          existingUser.emailVerification.lastAttemptAt,
        );
        const minutesSinceLastAttempt =
          (Date.now() - lastAttempt.getTime()) / 1000 / 60;
        if (minutesSinceLastAttempt < 1) {
          res.status(429).json({
            success: false,
            message: "Please wait a moment before requesting another code",
          });
          return;
        }
      }

      // Generate 6-digit code
      const verificationCode = Math.floor(
        100000 + Math.random() * 900000,
      ).toString();

      // Hash code for storage
      const hashedCode = crypto
        .createHash("sha256")
        .update(verificationCode)
        .digest("hex");

      const codeExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      if (existingUser) {
        // Update existing user with verification code
        existingUser.emailVerification = {
          code: hashedCode,
          codeExpiresAt,
          attempts: 0,
          lastAttemptAt: new Date(),
        };
        await existingUser.save();
      } else {
        // For new users, we'll create a temporary user record
        // This user will be fully activated after profile completion
        const tempUser = new User({
          authMethod: "email",
          email: normalizedEmail,
          firstName: "New",
          lastName: "User",
          emailVerification: {
            code: hashedCode,
            codeExpiresAt,
            attempts: 0,
            lastAttemptAt: new Date(),
          },
          isActive: false, // Not active until profile completed
        });
        await tempUser.save();
      }

      // Send the verification email
      const { sendSignInCodeEmail } = await import("../services/email");
      await sendSignInCodeEmail(normalizedEmail, verificationCode);

      res.json({
        success: true,
        message: "Verification code sent",
        data: {
          email: normalizedEmail,
          expiresIn: 600, // 10 minutes in seconds
        },
      });
    } catch (error) {
      console.error("Send code error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to send verification code",
      });
    }
  },
);

// Verify email code and login/register
router.post(
  "/email/verify-code",
  [
    body("email").isEmail().withMessage("Please enter a valid email"),
    body("code")
      .isLength({ min: 6, max: 6 })
      .withMessage("Invalid code format"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, code } = req.body;
      const normalizedEmail = email.toLowerCase().trim();
      const normalizedCode = typeof code === 'string' ? code.trim() : String(code);

      // Find user with verification code
      const user = await User.findOne({ email: normalizedEmail }).select(
        "+emailVerification.code +emailVerification.codeExpiresAt +emailVerification.attempts",
      );

      if (!user) {
        res.status(400).json({
          success: false,
          message: "Invalid email or code",
        });
        return;
      }

      // Check if code exists
      if (!user.emailVerification?.code) {
        res.status(400).json({
          success: false,
          message: "No verification code found. Please request a new one.",
        });
        return;
      }

      // Check attempt count
      const attempts = user.emailVerification.attempts || 0;
      if (attempts >= 5) {
        res.status(429).json({
          success: false,
          message: "Too many attempts. Please request a new code.",
        });
        return;
      }

      // Check expiration
      if (
        user.emailVerification.codeExpiresAt &&
        new Date() > user.emailVerification.codeExpiresAt
      ) {
        res.status(400).json({
          success: false,
          message: "Verification code has expired. Please request a new one.",
        });
        return;
      }

      // Hash provided code and compare
      const hashedCode = crypto.createHash("sha256").update(normalizedCode).digest("hex");
      if (hashedCode !== user.emailVerification.code) {
        // Increment attempts
        user.emailVerification.attempts = attempts + 1;
        await user.save();

        res.status(400).json({
          success: false,
          message: "Invalid verification code",
        });
        return;
      }

      // Code is valid! Clear verification data
      user.emailVerification.code = undefined;
      user.emailVerification.codeExpiresAt = undefined;
      user.emailVerification.attempts = 0;

      // Check if this is a new user (profile not completed)
      const isNewUser = !user.isActive || user.firstName === "New";
      const requiresProfile = isNewUser;

      // Generate tokens
      const tokens = generateTokens(user._id.toString());
      user.refreshToken = tokens.refreshToken;

      // IMPORTANT: Always activate user after email verification
      user.isActive = true;

      // Generate wallet for new users at verification time (not at profile completion)
      // Also regenerate if wallet exists but has no address
      if (isNewUser && !user.walletAddress && (!user.generatedWallet || !user.generatedWallet.address)) {
        console.log("[verify-code] Generating wallet for new user:", user._id);
        const generatedWallet = await generateWallet("local");
        console.log("[verify-code] Wallet generated:", generatedWallet.address);
        user.generatedWallet = generatedWallet;
      }

      await user.save();

      // If new user, they need to complete profile (just add their name)
      if (requiresProfile) {
        const walletInfo = user.generatedWallet
          ? {
              address: user.generatedWallet.address,
              chain: user.generatedWallet.chain || "avalancheFuji",
              provider: user.generatedWallet.provider || "local",
              isGenerated: true,
            }
          : null;

        const responseData = {
          success: true,
          message: "Email verified",
          data: {
            user: null,
            wallet: walletInfo,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            isNewUser: true,
            requiresProfile: true,
            email: normalizedEmail,
          },
        };
        console.log(
          "[verify-code] Response for new user:",
          JSON.stringify(responseData, null, 2),
        );
        res.json(responseData);
        return;
      }

      // Existing user - fully authenticated
      // Fix: If wallet exists but has no address, regenerate it
      if (user.generatedWallet && !user.generatedWallet.address) {
        console.log(
          "[verify-code] Regenerating wallet for user with missing address:",
          user._id,
        );
        const newWallet = await generateWallet("local");
        user.generatedWallet = newWallet;
        await user.save();
      }

      // Build wallet response - only include if address exists
      const walletResponse = user.generatedWallet?.address
        ? {
            address: user.generatedWallet.address,
            chain: user.generatedWallet.chain || "avalancheFuji",
            provider: user.generatedWallet.provider || "local",
            isGenerated: true,
          }
        : user.walletAddress
          ? {
              address: user.walletAddress,
              chain: "avalancheFuji",
              provider: "external",
              isGenerated: false,
            }
          : null;

      res.json({
        success: true,
        message: "Login successful",
        data: {
          user: {
            id: user._id.toString(),
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            phone: user.phone || null,
            authMethod: user.authMethod,
            wallet: walletResponse,
          },
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          isNewUser: false,
          requiresProfile: false,
          email: normalizedEmail,
        },
      });
    } catch (error) {
      console.error("Verify code error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to verify code",
      });
    }
  },
);

// Complete profile for new passwordless users
router.post(
  "/email/complete-profile",
  authenticate,
  [
    body("firstName").trim().notEmpty().withMessage("First name is required"),
    body("lastName").trim().notEmpty().withMessage("Last name is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      console.log("[complete-profile] Request received");
      const { firstName, lastName, phone } = req.body;
      const userId = req.user!._id;
      console.log("[complete-profile] User ID:", userId);

      const user = await User.findById(userId);
      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Update profile with name (wallet already created at email verification)
      user.firstName = firstName;
      user.lastName = lastName;
      if (phone) user.phone = phone;

      // Mark trial email as verified (using their email)
      user.trialEmailVerification = {
        email: user.email,
        verified: true,
        verifiedAt: new Date(),
      };

      await user.save();

      // Grant free trial tokens in background (don't block user)
      const walletAddress = user.generatedWallet?.address || user.walletAddress;

      if (walletAddress && !user.freeTokenGranted && isTokenConfigured()) {
        // Fire and forget - grant tokens in background
        (async () => {
          try {
            const promoUsersCount = await User.countDocuments({
              freeTokenGranted: true,
            });
            const tokenGrantResult = await grantLaunchPromo(
              walletAddress,
              promoUsersCount,
            );
            if (tokenGrantResult.success) {
              await User.findByIdAndUpdate(userId, { freeTokenGranted: true });
              console.log(
                `Granted ${tokenGrantResult.tokensGranted} tokens to ${walletAddress}`,
              );

              // Auto-approve escrow contract for email users
              // Need to refetch with encrypted private key since it has select: false
              if (isEscrowConfigured()) {
                const userWithKey = await User.findById(userId).select(
                  "+generatedWallet.encryptedPrivateKey",
                );
                if (userWithKey?.generatedWallet?.encryptedPrivateKey) {
                  console.log(`[Auth] Auto-approving escrow for user ${walletAddress}`);
                  const approveResult = await autoApproveEscrowForEmailUser(
                    walletAddress,
                    userWithKey.generatedWallet.encryptedPrivateKey,
                  );
                  if (approveResult.success) {
                    console.log(`[Auth] Auto-approve successful for ${walletAddress}: ${approveResult.txHash}`);
                  } else {
                    console.log(`[Auth] Auto-approve skipped/failed for ${walletAddress}: ${approveResult.error}`);
                  }
                }
              }
            }
          } catch (err) {
            console.error("Background token grant failed:", err);
          }
        })();
      }

      const walletResponse = user.generatedWallet
        ? {
            address: user.generatedWallet.address,
            chain: user.generatedWallet.chain || "avalancheFuji",
            provider: user.generatedWallet.provider || "local",
            isGenerated: true,
          }
        : user.walletAddress
          ? {
              address: user.walletAddress,
              chain: "avalancheFuji",
              provider: "external",
              isGenerated: false,
            }
          : null;

      const responseData = {
        success: true,
        message: "Profile completed",
        data: {
          user: {
            id: user._id.toString(),
            email: user.email || null,
            firstName: user.firstName,
            lastName: user.lastName,
            phone: user.phone || null,
            authMethod: user.authMethod,
            wallet: walletResponse,
          },
          freeTokenGranted: false,
          tokensGranted: 0,
        },
      };

      res.json(responseData);
    } catch (error) {
      console.error("Complete profile error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to complete profile",
      });
    }
  },
);

// ==================== EMAIL-BASED AUTHENTICATION (LEGACY) ====================

router.post(
  "/register",
  [
    body("email").isEmail().withMessage("Please enter a valid email"),
    body("password")
      .isLength({ min: 6 })
      .withMessage("Password must be at least 6 characters"),
    body("firstName").trim().notEmpty().withMessage("First name is required"),
    body("lastName").trim().notEmpty().withMessage("Last name is required"),
    body("walletProvider")
      .optional()
      .isIn(["local", "coinbase"])
      .withMessage("Wallet provider must be 'local' or 'coinbase'"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, firstName, lastName, phone, walletProvider } =
        req.body;

      const existingUser = await User.findOne({ email });
      if (existingUser) {
        res.status(400).json({
          success: false,
          message: "Email already registered",
        });
        return;
      }

      // Generate a wallet for the new user with specified provider
      // Falls back to local if coinbase fails or is not configured
      const preferredProvider: WalletProvider = walletProvider || "local";
      const generatedWallet = await generateWallet(preferredProvider);

      const user = new User({
        authMethod: "email",
        email,
        password,
        firstName,
        lastName,
        phone,
        generatedWallet,
      });

      const tokens = generateTokens(user._id.toString());
      user.refreshToken = tokens.refreshToken;

      await user.save();

      // Note: Free tokens are granted AFTER email verification in /wallet/trial/verify-code

      res.status(201).json({
        success: true,
        message: "Registration successful",
        data: {
          user: {
            id: user._id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            phone: user.phone,
            authMethod: user.authMethod,
            wallet: {
              address: generatedWallet.address,
              chain: generatedWallet.chain,
              provider: generatedWallet.provider,
              isGenerated: true,
            },
          },
          ...tokens,
        },
      });
    } catch (error) {
      console.error("Registration error:", error);
      res.status(500).json({
        success: false,
        message: "Error creating user",
      });
    }
  },
);

router.post(
  "/login",
  [
    body("email").isEmail().withMessage("Please enter a valid email"),
    body("password").notEmpty().withMessage("Password is required"),
    body("twoFactorCode").optional().isString(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, twoFactorCode } = req.body;

      const user = await User.findOne({ email }).select(
        "+password +twoFactorAuth.secret +twoFactorAuth.backupCodes",
      );

      if (!user) {
        res.status(401).json({
          success: false,
          message: "Invalid email or password",
        });
        return;
      }

      const isMatch = await user.comparePassword(password);

      if (!isMatch) {
        res.status(401).json({
          success: false,
          message: "Invalid email or password",
        });
        return;
      }

      if (!user.isActive) {
        res.status(401).json({
          success: false,
          message: "Account is deactivated",
        });
        return;
      }

      // Check if 2FA is enabled
      if (user.twoFactorAuth?.enabled) {
        if (!twoFactorCode) {
          // Return that 2FA is required
          res.json({
            success: true,
            message: "Two-factor authentication required",
            data: {
              requiresTwoFactor: true,
              userId: user._id,
            },
          });
          return;
        }

        // Verify 2FA code
        const isValidCode = otp.verify({
          token: twoFactorCode,
          secret: user.twoFactorAuth.secret!,
        });

        if (!isValidCode) {
          // Check backup codes
          const backupCodeIndex =
            user.twoFactorAuth.backupCodes?.indexOf(twoFactorCode);
          if (backupCodeIndex === undefined || backupCodeIndex === -1) {
            res.status(401).json({
              success: false,
              message: "Invalid two-factor authentication code",
            });
            return;
          }
          // Remove used backup code
          user.twoFactorAuth.backupCodes!.splice(backupCodeIndex, 1);
        }
      }

      const tokens = generateTokens(user._id.toString());
      user.refreshToken = tokens.refreshToken;
      await user.save();

      // Note: Free tokens are granted AFTER email verification in /wallet/trial/verify-code

      // Send login notification (don't await - fire and forget)
      if (user.deviceTokens && user.deviceTokens.length > 0) {
        const loginData = extractLoginData(req);
        sendNewLoginNotification(user, loginData).catch((err) =>
          console.error("Failed to send login notification:", err),
        );
      }

      res.json({
        success: true,
        message: "Login successful",
        data: {
          user: {
            id: user._id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            phone: user.phone,
            dateOfBirth: user.dateOfBirth,
            twoFactorEnabled: user.twoFactorAuth?.enabled || false,
            authMethod: user.authMethod,
            // Include wallet info for backend-managed wallets (don't include private keys)
            wallet: user.generatedWallet
              ? {
                  address: user.generatedWallet.address,
                  chain: user.generatedWallet.chain,
                  provider: user.generatedWallet.provider,
                  isGenerated: true,
                }
              : undefined,
          },
          ...tokens,
        },
      });
    } catch (error) {
      console.error("Login error:", error);
      res.status(500).json({
        success: false,
        message: "Error logging in",
      });
    }
  },
);

router.post(
  "/refresh",
  [
    body("refreshToken").notEmpty().withMessage("Refresh token is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { refreshToken } = req.body;

      const decoded = verifyToken(refreshToken);

      if (!decoded || decoded.type !== "refresh") {
        res.status(401).json({
          success: false,
          message: "Invalid refresh token",
        });
        return;
      }

      const user = await User.findById(decoded.userId).select("+refreshToken");

      if (!user || user.refreshToken !== refreshToken) {
        res.status(401).json({
          success: false,
          message: "Invalid refresh token",
        });
        return;
      }

      const tokens = generateTokens(user._id.toString());
      user.refreshToken = tokens.refreshToken;
      await user.save();

      res.json({
        success: true,
        data: tokens,
      });
    } catch (error) {
      console.error("Refresh token error:", error);
      res.status(500).json({
        success: false,
        message: "Error refreshing token",
      });
    }
  },
);

router.post(
  "/logout",
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    try {
      if (req.user) {
        req.user.refreshToken = undefined;
        await req.user.save();
      }

      res.json({
        success: true,
        message: "Logged out successfully",
      });
    } catch (error) {
      console.error("Logout error:", error);
      res.status(500).json({
        success: false,
        message: "Error logging out",
      });
    }
  },
);

router.post(
  "/forgot-password",
  [body("email").isEmail().withMessage("Please enter a valid email"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email } = req.body;

      console.log("Forgot password request for email:", email);

      // Find user by email
      const user = await User.findOne({ email: email.toLowerCase() });

      if (!user) {
        console.log("No user found for email:", email);
        // Don't reveal if user exists
        res.json({
          success: true,
          message: "If the email is registered, a reset code will be sent",
        });
        return;
      }

      console.log("User found:", user.email);

      // Generate 6-digit code
      const resetCode = Math.floor(100000 + Math.random() * 900000).toString();

      // Store hashed code with expiration
      user.passwordReset = {
        code: crypto.createHash("sha256").update(resetCode).digest("hex"),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
        attempts: 0,
        lastAttemptAt: undefined,
      };
      await user.save();

      // Send email with reset code
      try {
        const { sendPasswordResetEmail } = await import("../services/email");
        await sendPasswordResetEmail(user.email!, resetCode);
        console.log("Reset code email sent to:", user.email);
      } catch (emailError: any) {
        console.error("Email send error:", emailError.message || emailError);
        // Log code for development if email fails
        console.log(`[DEV] Reset code for ${email}: ${resetCode}`);
      }

      res.json({
        success: true,
        message: "If the email is registered, a reset code will be sent",
      });
    } catch (error) {
      console.error("Forgot password error:", error);
      res.status(500).json({
        success: false,
        message: "Error processing request",
      });
    }
  },
);

// Verify reset code
router.post(
  "/verify-reset-code",
  [
    body("email").isEmail().withMessage("Please enter a valid email"),
    body("code")
      .isLength({ min: 6, max: 6 })
      .withMessage("Invalid code format"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, code } = req.body;

      const user = await User.findOne({ email: email.toLowerCase() }).select(
        "+passwordReset.code",
      );

      if (!user || !user.passwordReset?.code) {
        res.status(400).json({
          success: false,
          message: "Invalid or expired reset code",
        });
        return;
      }

      // Check if too many attempts
      if (user.passwordReset.attempts && user.passwordReset.attempts >= 5) {
        res.status(429).json({
          success: false,
          message: "Too many attempts. Please request a new code.",
        });
        return;
      }

      // Check if expired
      if (
        user.passwordReset.expiresAt &&
        new Date() > user.passwordReset.expiresAt
      ) {
        res.status(400).json({
          success: false,
          message: "Reset code has expired. Please request a new one.",
        });
        return;
      }

      const hashedCode = crypto.createHash("sha256").update(code).digest("hex");

      if (hashedCode !== user.passwordReset.code) {
        // Increment attempts
        user.passwordReset.attempts = (user.passwordReset.attempts || 0) + 1;
        user.passwordReset.lastAttemptAt = new Date();
        await user.save();

        res.status(400).json({
          success: false,
          message: "Invalid reset code",
        });
        return;
      }

      // Generate a temporary token for password reset
      const resetToken = crypto.randomBytes(32).toString("hex");
      user.passwordResetToken = crypto
        .createHash("sha256")
        .update(resetToken)
        .digest("hex");
      user.passwordResetExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes
      user.passwordReset = undefined; // Clear the SMS code
      await user.save();

      res.json({
        success: true,
        message: "Code verified successfully",
        data: {
          resetToken,
        },
      });
    } catch (error) {
      console.error("Verify reset code error:", error);
      res.status(500).json({
        success: false,
        message: "Error verifying code",
      });
    }
  },
);

router.post(
  "/reset-password",
  [
    body("token").notEmpty().withMessage("Reset token is required"),
    body("password")
      .isLength({ min: 6 })
      .withMessage("Password must be at least 6 characters"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { token, password } = req.body;

      const hashedToken = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      const user = await User.findOne({
        passwordResetToken: hashedToken,
        passwordResetExpires: { $gt: Date.now() },
      });

      if (!user) {
        res.status(400).json({
          success: false,
          message: "Invalid or expired reset token",
        });
        return;
      }

      user.password = password;
      user.passwordResetToken = undefined;
      user.passwordResetExpires = undefined;
      user.refreshToken = undefined;
      await user.save();

      res.json({
        success: true,
        message: "Password reset successful",
      });
    } catch (error) {
      console.error("Reset password error:", error);
      res.status(500).json({
        success: false,
        message: "Error resetting password",
      });
    }
  },
);

// ==================== TWO-FACTOR AUTHENTICATION ====================

// Generate 2FA secret and QR code
router.post(
  "/2fa/setup",
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user!;

      if (user.twoFactorAuth?.enabled) {
        res.status(400).json({
          success: false,
          message: "Two-factor authentication is already enabled",
        });
        return;
      }

      // Generate secret
      const secret = otp.generateSecret();

      // Generate backup codes
      const backupCodes: string[] = [];
      for (let i = 0; i < 10; i++) {
        backupCodes.push(crypto.randomBytes(4).toString("hex").toUpperCase());
      }

      // Create otpauth URL for QR code
      const label = user.email || user.walletAddress || user._id.toString();
      const otpauthUrl = otp.keyuri(label, "MOM AI", secret);

      // Generate QR code as data URL
      const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl);

      // Temporarily store the secret (not enabled yet)
      user.twoFactorAuth = {
        enabled: false,
        secret,
        backupCodes,
      };
      await user.save();

      res.json({
        success: true,
        message: "2FA setup initiated",
        data: {
          secret,
          qrCode: qrCodeDataUrl,
          backupCodes,
        },
      });
    } catch (error) {
      console.error("2FA setup error:", error);
      res.status(500).json({
        success: false,
        message: "Error setting up 2FA",
      });
    }
  },
);

// Verify and enable 2FA
router.post(
  "/2fa/verify",
  authenticate,
  [
    body("code")
      .isLength({ min: 6, max: 6 })
      .withMessage("Invalid code format"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { code } = req.body;
      const user = await User.findById(req.user!._id).select(
        "+twoFactorAuth.secret",
      );

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      if (user.twoFactorAuth?.enabled) {
        res.status(400).json({
          success: false,
          message: "Two-factor authentication is already enabled",
        });
        return;
      }

      if (!user.twoFactorAuth?.secret) {
        res.status(400).json({
          success: false,
          message: "Please initiate 2FA setup first",
        });
        return;
      }

      // Verify the code
      const isValid = otp.verify({
        token: code,
        secret: user.twoFactorAuth.secret!,
      });

      if (!isValid) {
        res.status(400).json({
          success: false,
          message: "Invalid verification code",
        });
        return;
      }

      // Enable 2FA
      user.twoFactorAuth.enabled = true;
      user.twoFactorAuth.verifiedAt = new Date();
      await user.save();

      res.json({
        success: true,
        message: "Two-factor authentication enabled successfully",
      });
    } catch (error) {
      console.error("2FA verify error:", error);
      res.status(500).json({
        success: false,
        message: "Error verifying 2FA",
      });
    }
  },
);

// Disable 2FA
router.post(
  "/2fa/disable",
  authenticate,
  [
    body("password").notEmpty().withMessage("Password is required"),
    body("code")
      .isLength({ min: 6, max: 6 })
      .withMessage("Invalid code format"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { password, code } = req.body;
      const user = await User.findById(req.user!._id).select(
        "+password +twoFactorAuth.secret +twoFactorAuth.backupCodes",
      );

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Verify password
      const isPasswordValid = await user.comparePassword(password);
      if (!isPasswordValid) {
        res.status(401).json({
          success: false,
          message: "Invalid password",
        });
        return;
      }

      if (!user.twoFactorAuth?.enabled) {
        res.status(400).json({
          success: false,
          message: "Two-factor authentication is not enabled",
        });
        return;
      }

      // Verify the code
      const isValidCode = otp.verify({
        token: code,
        secret: user.twoFactorAuth.secret!,
      });

      // Also check backup codes
      const backupCodeIndex = user.twoFactorAuth.backupCodes?.indexOf(code);
      const isValidBackupCode =
        backupCodeIndex !== undefined && backupCodeIndex !== -1;

      if (!isValidCode && !isValidBackupCode) {
        res.status(400).json({
          success: false,
          message: "Invalid verification code",
        });
        return;
      }

      // Disable 2FA
      user.twoFactorAuth = {
        enabled: false,
        secret: undefined,
        backupCodes: undefined,
        verifiedAt: undefined,
      };
      await user.save();

      res.json({
        success: true,
        message: "Two-factor authentication disabled successfully",
      });
    } catch (error) {
      console.error("2FA disable error:", error);
      res.status(500).json({
        success: false,
        message: "Error disabling 2FA",
      });
    }
  },
);

// Get 2FA status
router.get(
  "/2fa/status",
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user!;

      res.json({
        success: true,
        data: {
          enabled: user.twoFactorAuth?.enabled || false,
          verifiedAt: user.twoFactorAuth?.verifiedAt,
        },
      });
    } catch (error) {
      console.error("2FA status error:", error);
      res.status(500).json({
        success: false,
        message: "Error getting 2FA status",
      });
    }
  },
);

// Regenerate backup codes
router.post(
  "/2fa/backup-codes",
  authenticate,
  [body("password").notEmpty().withMessage("Password is required"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { password } = req.body;
      const user = await User.findById(req.user!._id).select(
        "+password +twoFactorAuth.backupCodes",
      );

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Verify password
      const isPasswordValid = await user.comparePassword(password);
      if (!isPasswordValid) {
        res.status(401).json({
          success: false,
          message: "Invalid password",
        });
        return;
      }

      if (!user.twoFactorAuth?.enabled) {
        res.status(400).json({
          success: false,
          message: "Two-factor authentication is not enabled",
        });
        return;
      }

      // Generate new backup codes
      const backupCodes: string[] = [];
      for (let i = 0; i < 10; i++) {
        backupCodes.push(crypto.randomBytes(4).toString("hex").toUpperCase());
      }

      user.twoFactorAuth.backupCodes = backupCodes;
      await user.save();

      res.json({
        success: true,
        message: "Backup codes regenerated successfully",
        data: {
          backupCodes,
        },
      });
    } catch (error) {
      console.error("Backup codes regeneration error:", error);
      res.status(500).json({
        success: false,
        message: "Error regenerating backup codes",
      });
    }
  },
);

// ==================== DEV: Drop test emails ====================
router.post("/dev/drop-test-emails", async (req: Request, res: Response): Promise<void> => {
  const secret = req.headers["x-dev-secret"];
  if (secret !== process.env.JWT_SECRET) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }

  const emails = ["github@bitsyouneed.com", "subscriptions@bitsyouneed.com"];
  const results: Record<string, number> = {};

  for (const email of emails) {
    const result = await User.deleteMany({ email });
    results[email] = result.deletedCount;
  }

  res.json({ success: true, message: "Test emails dropped", data: results });
});

export default router;

import express, { Request, Response } from "express";
import { body } from "express-validator";
import crypto from "crypto";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";
import User, { AIProvider, WalletProvider } from "../models/User";
import {
  generateWallet,
  generateLocalWallet,
  getUserWalletAddress,
  getUserWalletChain,
  decryptPrivateKey,
} from "../utils/wallet";
import { getTokenBalance, isTokenConfigured } from "../services/momaiToken";
import { getSeasonPassForWallet } from "../services/nftMinting";

// Simple encryption for API keys (use a proper key management system in production)
const ENCRYPTION_KEY =
  process.env.API_KEY_ENCRYPTION_SECRET ||
  "default-encryption-key-change-me-32c";
const IV_LENGTH = 16;

function encryptApiKey(text: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(
    "aes-256-cbc",
    Buffer.from(ENCRYPTION_KEY.padEnd(32).slice(0, 32)),
    iv,
  );
  let encrypted = cipher.update(text);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

function decryptApiKey(text: string): string {
  const textParts = text.split(":");
  const iv = Buffer.from(textParts.shift()!, "hex");
  const encryptedText = Buffer.from(textParts.join(":"), "hex");
  const decipher = crypto.createDecipheriv(
    "aes-256-cbc",
    Buffer.from(ENCRYPTION_KEY.padEnd(32).slice(0, 32)),
    iv,
  );
  let decrypted = decipher.update(encryptedText);
  decrypted = Buffer.concat([decrypted, decipher.final()]);
  return decrypted.toString();
}

export { decryptApiKey };

const router = express.Router();

// Admin endpoint to delete a user by email
router.delete(
  "/admin/user/:email",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const adminKey = req.headers["x-admin-key"];
      const expectedKey = process.env.JWT_SECRET;

      if (!adminKey || adminKey !== expectedKey) {
        res.status(401).json({ success: false, message: "Unauthorized" });
        return;
      }

      const email = req.params.email.toLowerCase();
      const result = await User.deleteOne({ email });

      res.json({
        success: true,
        message: result.deletedCount > 0 ? "User deleted" : "User not found",
        deletedCount: result.deletedCount,
      });
    } catch (error) {
      console.error("Delete user error:", error);
      res.status(500).json({ success: false, message: "Error deleting user" });
    }
  },
);

// Admin endpoint to regenerate wallets for email users (add mnemonic)
// Protected by admin key, not user auth
router.post(
  "/admin/regenerate-wallets",
  async (req: Request, res: Response): Promise<void> => {
    try {
      // Verify admin key
      const adminKey = req.headers["x-admin-key"];
      const expectedKey = process.env.JWT_SECRET; // Use JWT_SECRET as admin key

      if (!adminKey || adminKey !== expectedKey) {
        res.status(401).json({
          success: false,
          message: "Unauthorized - Invalid admin key",
        });
        return;
      }

      // Find all email users with local wallets
      const usersWithWallets = await User.find({
        authMethod: "email",
        "generatedWallet.provider": "local",
        "generatedWallet.address": { $exists: true },
      }).select(
        "+generatedWallet.encryptedPrivateKey +generatedWallet.encryptedMnemonic",
      );

      // Find email users without wallets
      const usersWithoutWallets = await User.find({
        authMethod: "email",
        $or: [
          { generatedWallet: { $exists: false } },
          { "generatedWallet.address": { $exists: false } },
          { "generatedWallet.address": null },
          { "generatedWallet.address": "" },
        ],
      });

      const results: Array<{
        email: string;
        status: string;
        oldAddress?: string;
        newAddress?: string;
        error?: string;
      }> = [];

      // Process users with existing wallets (regenerate if no mnemonic)
      for (const user of usersWithWallets) {
        try {
          // Check if user already has a mnemonic
          if (user.generatedWallet?.encryptedMnemonic) {
            results.push({
              email: user.email || "unknown",
              status: "skipped",
              oldAddress: user.generatedWallet.address,
            });
            continue;
          }

          const oldAddress = user.generatedWallet?.address;

          // Generate new wallet with mnemonic
          const newWallet = generateLocalWallet();

          // Update user's wallet
          user.generatedWallet = newWallet;
          await user.save();

          results.push({
            email: user.email || "unknown",
            status: "regenerated",
            oldAddress,
            newAddress: newWallet.address,
          });
        } catch (error: any) {
          results.push({
            email: user.email || "unknown",
            status: "error",
            error: error.message,
          });
        }
      }

      // Process users without wallets (generate new)
      for (const user of usersWithoutWallets) {
        try {
          // Generate new wallet with mnemonic
          const newWallet = generateLocalWallet();

          // Update user's wallet
          user.generatedWallet = newWallet;
          await user.save();

          results.push({
            email: user.email || "unknown",
            status: "generated",
            newAddress: newWallet.address,
          });
        } catch (error: any) {
          results.push({
            email: user.email || "unknown",
            status: "error",
            error: error.message,
          });
        }
      }

      const summary = {
        total: usersWithWallets.length + usersWithoutWallets.length,
        regenerated: results.filter((r) => r.status === "regenerated").length,
        generated: results.filter((r) => r.status === "generated").length,
        skipped: results.filter((r) => r.status === "skipped").length,
        errors: results.filter((r) => r.status === "error").length,
      };

      res.json({
        success: true,
        message: "Wallet regeneration complete",
        data: {
          summary,
          results,
        },
      });
    } catch (error) {
      console.error("Admin regenerate wallets error:", error);
      res.status(500).json({
        success: false,
        message: "Error regenerating wallets",
      });
    }
  },
);

// Admin endpoint to check user and grant tokens
router.post(
  "/admin/grant-tokens",
  [
    body("walletAddress").notEmpty().withMessage("Wallet address is required"),
    body("adminKey").notEmpty().withMessage("Admin key is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { walletAddress, adminKey } = req.body;

      if (adminKey !== process.env.JWT_SECRET) {
        res.status(403).json({ success: false, message: "Unauthorized" });
        return;
      }

      // Find user by walletAddress (external) or generatedWallet.address (email users)
      let user = await User.findOne({
        $or: [
          { walletAddress: { $regex: new RegExp(`^${walletAddress}$`, "i") } },
          {
            "generatedWallet.address": {
              $regex: new RegExp(`^${walletAddress}$`, "i"),
            },
          },
        ],
      });

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Check current status
      const status = {
        freeTokenGranted: user.freeTokenGranted,
        walletAddress: user.walletAddress,
        email: user.email,
      };

      // If already granted, check if they want to force re-grant
      const forceGrant = req.body.force === true;
      if (user.freeTokenGranted && !forceGrant) {
        res.json({
          success: true,
          message:
            "User already received free tokens (use force:true to re-grant)",
          data: status,
        });
        return;
      }

      // Import and call grant function
      const { grantLaunchPromo, isTokenConfigured, getLaunchPromoConfig } =
        await import("../services/momaiToken");

      if (!isTokenConfigured()) {
        res.json({
          success: false,
          message: "Token system not configured",
          data: status,
        });
        return;
      }

      const promoUsersCount = await User.countDocuments({
        freeTokenGranted: true,
      });
      const promoConfig = getLaunchPromoConfig();

      console.log(
        `Admin granting tokens to ${walletAddress}, ${promoUsersCount}/${promoConfig.maxUsers} promo users`,
      );

      const result = await grantLaunchPromo(
        walletAddress.toLowerCase(),
        promoUsersCount,
      );

      if (result.success) {
        user.freeTokenGranted = true;
        await user.save();

        res.json({
          success: true,
          message: `Granted ${result.tokensGranted} tokens`,
          data: {
            ...status,
            freeTokenGranted: true,
            tokensGranted: result.tokensGranted,
            tokenTxHash: result.tokenTxHash,
            gasSent: result.gasSent,
            gasTxHash: result.gasTxHash,
          },
        });
      } else {
        res.json({
          success: false,
          message: result.error || "Failed to grant tokens",
          data: status,
        });
      }
    } catch (error) {
      console.error("Admin grant tokens error:", error);
      res.status(500).json({
        success: false,
        message: "Error granting tokens",
      });
    }
  },
);

// Admin endpoint to fix user email by wallet address (no auth required, uses admin key)
router.post(
  "/admin/fix-email",
  [
    body("walletAddress").notEmpty().withMessage("Wallet address is required"),
    body("email").isEmail().withMessage("Valid email is required"),
    body("adminKey").notEmpty().withMessage("Admin key is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { walletAddress, email, adminKey } = req.body;

      // Simple admin key check (use JWT_SECRET as admin key)
      if (adminKey !== process.env.JWT_SECRET) {
        res.status(403).json({
          success: false,
          message: "Unauthorized",
        });
        return;
      }

      // Find user by wallet address (check generatedWallet, externalWallet, and walletAddress)
      let user = await User.findOne({
        "generatedWallet.address": {
          $regex: new RegExp(`^${walletAddress}$`, "i"),
        },
      });

      if (!user) {
        user = await User.findOne({
          "externalWallet.address": {
            $regex: new RegExp(`^${walletAddress}$`, "i"),
          },
        });
      }

      if (!user) {
        user = await User.findOne({
          walletAddress: {
            $regex: new RegExp(`^${walletAddress}$`, "i"),
          },
        });
      }

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Update email
      user.email = email.toLowerCase();
      await user.save();

      res.json({
        success: true,
        message: "Email updated successfully",
        data: { email: user.email },
      });
    } catch (error) {
      console.error("Admin fix email error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating email",
      });
    }
  },
);

// Admin endpoint to regenerate wallet for a user (fixes broken wallets)
router.post(
  "/admin/regenerate-wallet",
  [
    body("email").isEmail().withMessage("Valid email is required"),
    body("adminKey").notEmpty().withMessage("Admin key is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, adminKey } = req.body;

      if (adminKey !== process.env.JWT_SECRET) {
        res.status(403).json({ success: false, message: "Unauthorized" });
        return;
      }

      const user = await User.findOne({ email: email.toLowerCase() });

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      if (user.authMethod !== "email") {
        res.status(400).json({
          success: false,
          message: "Can only regenerate wallets for email auth users",
        });
        return;
      }

      // Generate new wallet
      const newWallet = generateLocalWallet();

      // Update user with new wallet using findOneAndUpdate to ensure encrypted fields are saved
      await User.findOneAndUpdate(
        { _id: user._id },
        {
          $set: {
            generatedWallet: {
              provider: newWallet.provider,
              address: newWallet.address,
              encryptedPrivateKey: newWallet.encryptedPrivateKey,
              encryptedMnemonic: newWallet.encryptedMnemonic,
              chain: newWallet.chain,
              createdAt: newWallet.createdAt,
            },
          },
        },
      );

      res.json({
        success: true,
        message: "Wallet regenerated successfully",
        data: {
          address: newWallet.address,
          chain: newWallet.chain,
          provider: newWallet.provider,
          hasEncryptedKey: !!newWallet.encryptedPrivateKey,
          hasEncryptedMnemonic: !!newWallet.encryptedMnemonic,
        },
      });
    } catch (error) {
      console.error("Admin regenerate wallet error:", error);
      res.status(500).json({
        success: false,
        message: "Error regenerating wallet",
      });
    }
  },
);

// Admin endpoint to check user by email (no auth required, uses admin key)
router.get(
  "/admin/check-user",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, adminKey } = req.query;

      if (adminKey !== process.env.JWT_SECRET) {
        res.status(403).json({ success: false, message: "Unauthorized" });
        return;
      }

      if (!email) {
        res.status(400).json({ success: false, message: "Email is required" });
        return;
      }

      const user = await User.findOne({
        email: (email as string).toLowerCase(),
      }).select(
        "+generatedWallet.encryptedPrivateKey +generatedWallet.encryptedMnemonic",
      );

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      res.json({
        success: true,
        data: {
          id: user._id,
          email: user.email,
          authMethod: user.authMethod,
          walletAddress: user.walletAddress,
          generatedWallet: user.generatedWallet
            ? {
                address: user.generatedWallet.address,
                chain: user.generatedWallet.chain,
                provider: user.generatedWallet.provider,
                hasEncryptedKey: !!user.generatedWallet.encryptedPrivateKey,
                hasEncryptedMnemonic: !!user.generatedWallet.encryptedMnemonic,
              }
            : null,
          freeTokenGranted: user.freeTokenGranted,
          trialEmailVerification: user.trialEmailVerification,
        },
      });
    } catch (error) {
      console.error("Admin check user error:", error);
      res.status(500).json({
        success: false,
        message: "Error checking user",
      });
    }
  },
);

router.use(authenticate);

router.get("/me", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user!;
    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);

    // Get token balance if wallet exists and token system is configured
    let tokenBalance = 0;
    const tokenConfigured = isTokenConfigured(walletChain as any);
    console.log(
      `[/me] Wallet: ${walletAddress}, Chain: ${walletChain}, TokenConfigured: ${tokenConfigured}`,
    );

    if (walletAddress && tokenConfigured) {
      try {
        tokenBalance = await getTokenBalance(walletAddress, walletChain as any);
        console.log(
          `[/me] Token balance for ${walletAddress}: ${tokenBalance}`,
        );
      } catch (err) {
        console.error("Error fetching token balance:", err);
      }
    }

    // Determine wallet info
    const walletInfo = walletAddress
      ? {
          address: walletAddress,
          chain: walletChain,
          provider: user.generatedWallet?.provider || "external",
          isGenerated: !!user.generatedWallet?.address && user.generatedWallet?.provider !== "external",
        }
      : null;

    res.json({
      success: true,
      data: {
        user: {
          id: user._id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          phone: user.phone,
          dateOfBirth: user.dateOfBirth,
          address: user.address,
          emergencyContact: user.emergencyContact,
          insurance: user.insurance,
          notificationSettings: user.notificationSettings,
          authMethod: user.authMethod,
          walletAddress: user.walletAddress,
          wallet: walletInfo,
          createdAt: user.createdAt,
        },
        wallet: walletInfo,
        tokens: {
          balance: tokenBalance,
          chain: walletChain,
        },
      },
    });
  } catch (error) {
    console.error("Get profile error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching profile",
    });
  }
});

router.put(
  "/me",
  [
    body("firstName")
      .optional()
      .trim()
      .notEmpty()
      .withMessage("First name cannot be empty"),
    body("lastName")
      .optional()
      .trim()
      .notEmpty()
      .withMessage("Last name cannot be empty"),
    body("phone").optional().trim(),
    body("dateOfBirth").optional(),
    body("address").optional().isObject(),
    body("emergencyContact").optional().isObject(),
    body("insurance").optional().isObject(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        firstName,
        lastName,
        phone,
        dateOfBirth,
        address,
        emergencyContact,
        insurance,
      } = req.body;

      if (firstName) req.user!.firstName = firstName;
      if (lastName) req.user!.lastName = lastName;
      if (phone !== undefined) req.user!.phone = phone;
      if (dateOfBirth !== undefined)
        req.user!.dateOfBirth = dateOfBirth ? new Date(dateOfBirth) : undefined;

      // Update address fields
      if (address !== undefined) {
        req.user!.address = {
          street: address.street,
          city: address.city,
          state: address.state,
          zipCode: address.zipCode,
        };
      }

      // Update emergency contact fields
      if (emergencyContact !== undefined) {
        req.user!.emergencyContact = {
          name: emergencyContact.name,
          phone: emergencyContact.phone,
          relationship: emergencyContact.relationship,
        };
      }

      // Update insurance fields
      if (insurance !== undefined) {
        req.user!.insurance = {
          hasInsurance: insurance.hasInsurance ?? false,
          provider: insurance.provider,
          policyNumber: insurance.policyNumber,
          groupNumber: insurance.groupNumber,
          subscriberName: insurance.subscriberName,
          subscriberId: insurance.subscriberId,
          effectiveDate: insurance.effectiveDate
            ? new Date(insurance.effectiveDate)
            : undefined,
          expirationDate: insurance.expirationDate
            ? new Date(insurance.expirationDate)
            : undefined,
        };
      }

      await req.user!.save();

      res.json({
        success: true,
        message: "Profile updated successfully",
        data: {
          user: {
            id: req.user!._id,
            email: req.user!.email,
            firstName: req.user!.firstName,
            lastName: req.user!.lastName,
            phone: req.user!.phone,
            dateOfBirth: req.user!.dateOfBirth,
            address: req.user!.address,
            emergencyContact: req.user!.emergencyContact,
            insurance: req.user!.insurance,
          },
        },
      });
    } catch (error) {
      console.error("Update profile error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating profile",
      });
    }
  },
);

router.put(
  "/me/notifications",
  [
    body("pushEnabled").optional().isBoolean(),
    body("emailEnabled").optional().isBoolean(),
    body("reminderTimes").optional().isArray(),
    body("leaveVoicemail").optional().isBoolean(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { pushEnabled, emailEnabled, reminderTimes, leaveVoicemail } =
        req.body;

      if (pushEnabled !== undefined) {
        req.user!.notificationSettings.pushEnabled = pushEnabled;
      }
      if (emailEnabled !== undefined) {
        req.user!.notificationSettings.emailEnabled = emailEnabled;
      }
      if (reminderTimes !== undefined) {
        req.user!.notificationSettings.reminderTimes = reminderTimes;
      }
      if (leaveVoicemail !== undefined) {
        req.user!.notificationSettings.leaveVoicemail = leaveVoicemail;
      }

      await req.user!.save();

      res.json({
        success: true,
        message: "Notification settings updated",
        data: {
          notificationSettings: req.user!.notificationSettings,
        },
      });
    } catch (error) {
      console.error("Update notifications error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating notification settings",
      });
    }
  },
);

router.put(
  "/me/device-token",
  [
    body("token").notEmpty().withMessage("Device token is required"),
    body("platform")
      .optional()
      .isIn(["ios", "android"])
      .withMessage("Platform must be ios or android"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { token, platform = "ios" } = req.body;

      const existingToken = req.user!.deviceTokens.find(
        (dt) => dt.token === token,
      );

      if (!existingToken) {
        req.user!.deviceTokens.push({ token, platform, createdAt: new Date() });
        await req.user!.save();
      }

      res.json({
        success: true,
        message: "Device token registered",
      });
    } catch (error) {
      console.error("Register device token error:", error);
      res.status(500).json({
        success: false,
        message: "Error registering device token",
      });
    }
  },
);

router.delete(
  "/me/device-token",
  [body("token").notEmpty().withMessage("Device token is required"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { token } = req.body;

      req.user!.deviceTokens = req.user!.deviceTokens.filter(
        (dt) => dt.token !== token,
      );
      await req.user!.save();

      res.json({
        success: true,
        message: "Device token removed",
      });
    } catch (error) {
      console.error("Remove device token error:", error);
      res.status(500).json({
        success: false,
        message: "Error removing device token",
      });
    }
  },
);

router.put(
  "/me/password",
  [
    body("currentPassword")
      .notEmpty()
      .withMessage("Current password is required"),
    body("newPassword")
      .isLength({ min: 6 })
      .withMessage("New password must be at least 6 characters"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { currentPassword, newPassword } = req.body;

      const user = await User.findById(req.user!._id).select("+password");

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      const isMatch = await user.comparePassword(currentPassword);

      if (!isMatch) {
        res.status(400).json({
          success: false,
          message: "Current password is incorrect",
        });
        return;
      }

      user.password = newPassword;
      await user.save();

      res.json({
        success: true,
        message: "Password changed successfully",
      });
    } catch (error) {
      console.error("Change password error:", error);
      res.status(500).json({
        success: false,
        message: "Error changing password",
      });
    }
  },
);

// ==================== WALLET ====================

// Generate a wallet for existing email users who don't have one
router.post(
  "/me/wallet/generate",
  [
    body("provider")
      .optional()
      .isIn(["local", "coinbase"])
      .withMessage("Provider must be 'local' or 'coinbase'"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user!;
      const { provider } = req.body;

      // Check if user already has a wallet
      const existingWallet = getUserWalletAddress(user);
      if (existingWallet) {
        res.status(400).json({
          success: false,
          message: "User already has a wallet",
          data: {
            wallet: {
              address: existingWallet,
              chain: getUserWalletChain(user),
              provider: user.generatedWallet?.provider || "external",
              isGenerated: !!user.generatedWallet?.address && user.generatedWallet?.provider !== "external",
            },
          },
        });
        return;
      }

      // Generate new wallet with specified provider
      const preferredProvider: WalletProvider = provider || "local";
      const generatedWallet = await generateWallet(preferredProvider);
      user.generatedWallet = generatedWallet;
      await user.save();

      res.json({
        success: true,
        message: "Wallet generated successfully",
        data: {
          wallet: {
            address: generatedWallet.address,
            chain: generatedWallet.chain,
            provider: generatedWallet.provider,
            isGenerated: true,
          },
        },
      });
    } catch (error) {
      console.error("Generate wallet error:", error);
      res.status(500).json({
        success: false,
        message: "Error generating wallet",
      });
    }
  },
);

// Get wallet info
router.get("/me/wallet", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user!;
    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);

    if (!walletAddress) {
      res.status(404).json({
        success: false,
        message: "No wallet found. Generate one first.",
      });
      return;
    }

    // Get token balance
    let tokenBalance = 0;
    if (isTokenConfigured(walletChain)) {
      try {
        tokenBalance = await getTokenBalance(walletAddress, walletChain);
      } catch (err) {
        console.error("Error fetching token balance:", err);
      }
    }

    // Get season pass info (include expired passes — user still owns the NFT)
    let seasonPass: { tokenId: string; tier: string; expiresAt: string; isValid: boolean } | null = null;
    try {
      console.log(`[Wallet] Checking season pass for ${walletAddress}`);
      const pass = await getSeasonPassForWallet(walletAddress);
      console.log(`[Wallet] Season pass result:`, pass ? `tokenId=${pass.tokenId}, valid=${pass.isValid}, chain=${pass.chain}` : "null");
      if (pass) {
        seasonPass = {
          tokenId: pass.tokenId,
          tier: pass.tierName,
          expiresAt: pass.expiresAt.toISOString(),
          isValid: pass.isValid,
        };
      }
    } catch (err) {
      console.error("Error fetching season pass:", err);
    }

    // Get native balance (AVAX) and USDT balance
    let nativeBalance = "0";
    let usdtBalance = "0";
    try {
      const { ethers } = await import("ethers");
      const chainConfigs: Record<string, string> = {
        avalancheFuji: "https://api.avax-test.network/ext/bc/C/rpc",
        avalanche: process.env.AVALANCHE_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
      };
      const rpcUrl = chainConfigs[walletChain] || chainConfigs["avalancheFuji"];
      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const balance = await provider.getBalance(walletAddress);
      nativeBalance = ethers.formatEther(balance);

      // Fetch USDT balance
      const usdtAddresses: Record<string, string> = {
        avalancheFuji: "0xb64808c1Aaf5374794aE91C7C6331f48367fec32", // MockUSDT (USDT.BMW)
        avalanche: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7",
      };
      const usdtAddr = usdtAddresses[walletChain];
      if (usdtAddr) {
        const erc20 = new ethers.Contract(
          usdtAddr,
          ["function balanceOf(address) view returns (uint256)"],
          provider,
        );
        const usdtRaw = await erc20.balanceOf(walletAddress);
        usdtBalance = ethers.formatUnits(usdtRaw, 6);
      }
    } catch (err) {
      console.error("Error fetching balances:", err);
    }

    res.json({
      success: true,
      data: {
        wallet: {
          address: walletAddress,
          chain: walletChain,
          provider: user.generatedWallet?.provider || "external",
          isGenerated: !!user.generatedWallet?.address && user.generatedWallet?.provider !== "external",
        },
        tokens: {
          balance: tokenBalance,
          chain: walletChain,
        },
        nativeBalance: {
          balance: nativeBalance,
          symbol: "AVAX",
        },
        usdtBalance: {
          balance: usdtBalance,
          symbol: "USDT",
        },
        seasonPass,
      },
    });
  } catch (error) {
    console.error("Get wallet error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching wallet info",
    });
  }
});

// Export wallet secrets (private key and mnemonic) - requires password verification
router.post(
  "/me/wallet/export",
  [
    body("password")
      .notEmpty()
      .withMessage("Password is required for security verification"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { password } = req.body;
      const userId = req.user!._id;

      // Get user with password for verification
      const user = await User.findById(userId).select(
        "+password +generatedWallet.encryptedPrivateKey +generatedWallet.encryptedMnemonic",
      );

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Verify this is an email auth user with a password
      if (user.authMethod !== "email" || !user.password) {
        res.status(400).json({
          success: false,
          message:
            "Wallet export is only available for email-authenticated users",
        });
        return;
      }

      // Verify password
      const isMatch = await user.comparePassword(password);
      if (!isMatch) {
        res.status(401).json({
          success: false,
          message: "Incorrect password",
        });
        return;
      }

      // Check if user has a generated wallet
      if (!user.generatedWallet?.address) {
        res.status(404).json({
          success: false,
          message: "No generated wallet found",
        });
        return;
      }

      // Only local wallets have exportable private keys
      if (user.generatedWallet.provider !== "local") {
        res.status(400).json({
          success: false,
          message:
            "Only locally generated wallets can be exported. Coinbase wallets are managed by Coinbase.",
        });
        return;
      }

      // Decrypt and return the secrets
      const privateKey = user.generatedWallet.encryptedPrivateKey
        ? decryptPrivateKey(user.generatedWallet.encryptedPrivateKey)
        : null;

      const mnemonic = user.generatedWallet.encryptedMnemonic
        ? decryptPrivateKey(user.generatedWallet.encryptedMnemonic)
        : null;

      res.json({
        success: true,
        message: "Wallet secrets retrieved successfully",
        data: {
          address: user.generatedWallet.address,
          privateKey,
          mnemonic,
          chain: user.generatedWallet.chain,
          warning:
            "NEVER share your private key or mnemonic with anyone. Anyone with access to these can steal your funds.",
        },
      });
    } catch (error) {
      console.error("Export wallet error:", error);
      res.status(500).json({
        success: false,
        message: "Error exporting wallet",
      });
    }
  },
);

// Export wallet via OTP — Step 1: Send verification code to user's email
router.post(
  "/me/wallet/export/send-code",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!._id;
      const user = await User.findById(userId);

      if (!user || !user.email) {
        res.status(400).json({
          success: false,
          message: "No email address associated with this account",
        });
        return;
      }

      if (!user.generatedWallet?.address || user.generatedWallet.provider !== "local") {
        res.status(400).json({
          success: false,
          message: "No exportable wallet found",
        });
        return;
      }

      // Rate limit — 1 minute between requests
      if (user.emailVerification?.lastAttemptAt) {
        const minutesSince = (Date.now() - new Date(user.emailVerification.lastAttemptAt).getTime()) / 1000 / 60;
        if (minutesSince < 1) {
          res.status(429).json({
            success: false,
            message: "Please wait a moment before requesting another code",
          });
          return;
        }
      }

      // Generate 6-digit code
      const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
      const hashedCode = crypto.createHash("sha256").update(verificationCode).digest("hex");

      user.emailVerification = {
        code: hashedCode,
        codeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
        attempts: 0,
        lastAttemptAt: new Date(),
      };
      await user.save();

      const { sendWalletExportCodeEmail } = await import("../services/email");
      await sendWalletExportCodeEmail(user.email, verificationCode);

      res.json({
        success: true,
        message: "Verification code sent",
        data: {
          email: user.email.replace(/(.{2})(.*)(@.*)/, "$1***$3"),
          expiresIn: 600,
        },
      });
    } catch (error) {
      console.error("Export wallet send-code error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to send verification code",
      });
    }
  },
);

// Export wallet via OTP — Step 2: Verify code and return secrets
router.post(
  "/me/wallet/export/verify-code",
  [
    body("code").isLength({ min: 6, max: 6 }).withMessage("Code must be 6 digits"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { code } = req.body;
      const userId = req.user!._id;

      const user = await User.findById(userId).select(
        "+emailVerification.code +emailVerification.codeExpiresAt +emailVerification.attempts +generatedWallet.encryptedPrivateKey +generatedWallet.encryptedMnemonic",
      );

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      if (!user.emailVerification?.code || !user.emailVerification.codeExpiresAt) {
        res.status(400).json({ success: false, message: "No verification code requested" });
        return;
      }

      // Check expiry
      if (new Date() > new Date(user.emailVerification.codeExpiresAt)) {
        res.status(400).json({ success: false, message: "Verification code has expired" });
        return;
      }

      // Check max attempts
      if ((user.emailVerification.attempts || 0) >= 5) {
        res.status(429).json({ success: false, message: "Too many attempts. Please request a new code." });
        return;
      }

      // Verify code
      const hashedCode = crypto.createHash("sha256").update(code).digest("hex");
      if (hashedCode !== user.emailVerification.code) {
        user.emailVerification.attempts = (user.emailVerification.attempts || 0) + 1;
        await user.save();
        res.status(401).json({ success: false, message: "Incorrect verification code" });
        return;
      }

      // Clear the verification code after successful use
      user.emailVerification = undefined as any;
      await user.save();

      // Check wallet
      if (!user.generatedWallet?.address || user.generatedWallet.provider !== "local") {
        res.status(400).json({ success: false, message: "No exportable wallet found" });
        return;
      }

      // Decrypt secrets
      const privateKey = user.generatedWallet.encryptedPrivateKey
        ? decryptPrivateKey(user.generatedWallet.encryptedPrivateKey)
        : null;
      const mnemonic = user.generatedWallet.encryptedMnemonic
        ? decryptPrivateKey(user.generatedWallet.encryptedMnemonic)
        : null;

      res.json({
        success: true,
        message: "Wallet secrets retrieved successfully",
        data: {
          address: user.generatedWallet.address,
          privateKey,
          mnemonic,
          chain: user.generatedWallet.chain,
          warning: "NEVER share your private key or mnemonic with anyone. Anyone with access to these can steal your funds.",
        },
      });
    } catch (error) {
      console.error("Export wallet verify-code error:", error);
      res.status(500).json({ success: false, message: "Error exporting wallet" });
    }
  },
);

// ==================== WALLET SEND (OTP-protected transfers) ====================

// Send OTP for wallet transfer verification
router.post(
  "/me/wallet/send/send-code",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!._id;
      const user = await User.findById(userId);

      if (!user || !user.email) {
        res.status(400).json({ success: false, message: "No email address associated with this account" });
        return;
      }

      if (!user.generatedWallet?.address || user.generatedWallet.provider !== "local") {
        res.status(400).json({ success: false, message: "No local wallet found" });
        return;
      }

      // Rate limit — 1 minute between requests
      if (user.emailVerification?.lastAttemptAt) {
        const minutesSince = (Date.now() - new Date(user.emailVerification.lastAttemptAt).getTime()) / 1000 / 60;
        if (minutesSince < 1) {
          res.status(429).json({ success: false, message: "Please wait a moment before requesting another code" });
          return;
        }
      }

      const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
      const hashedCode = crypto.createHash("sha256").update(verificationCode).digest("hex");

      user.emailVerification = {
        code: hashedCode,
        codeExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
        attempts: 0,
        lastAttemptAt: new Date(),
      };
      await user.save();

      // Use a simple code email for now — transfer details are confirmed in the confirm step
      const { sendWalletTransferCodeEmail } = await import("../services/email");
      const tokenType = req.body.tokenType || "avax";
      const amount = req.body.amount || "0";
      const toAddress = req.body.to || "pending";
      await sendWalletTransferCodeEmail(user.email, verificationCode, tokenType, amount, toAddress);

      res.json({
        success: true,
        message: "Verification code sent",
        data: {
          email: user.email.replace(/(.{2})(.*)(@.*)/, "$1***$3"),
          expiresIn: 600,
        },
      });
    } catch (error) {
      console.error("Send transfer code error:", error);
      res.status(500).json({ success: false, message: "Failed to send verification code" });
    }
  },
);

// Confirm wallet transfer with OTP code
router.post(
  "/me/wallet/send/confirm",
  [
    body("code").isLength({ min: 6, max: 6 }).withMessage("Code must be 6 digits"),
    body("to").matches(/^0x[a-fA-F0-9]{40}$/).withMessage("Invalid recipient address"),
    body("tokenType").isIn(["avax", "usdt", "momai", "nft"]).withMessage("Invalid token type"),
    body("amount").notEmpty().withMessage("Amount is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { code, to, tokenType, amount, tokenId } = req.body;
      const userId = req.user!._id;

      // Verify OTP
      const user = await User.findById(userId).select(
        "+emailVerification.code +emailVerification.codeExpiresAt +emailVerification.attempts +generatedWallet.encryptedPrivateKey",
      );

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      if (!user.emailVerification?.code || !user.emailVerification.codeExpiresAt) {
        res.status(400).json({ success: false, message: "No verification code requested" });
        return;
      }

      if (new Date() > new Date(user.emailVerification.codeExpiresAt)) {
        res.status(400).json({ success: false, message: "Verification code has expired" });
        return;
      }

      if ((user.emailVerification.attempts || 0) >= 5) {
        res.status(429).json({ success: false, message: "Too many attempts. Please request a new code." });
        return;
      }

      const hashedCode = crypto.createHash("sha256").update(code).digest("hex");
      if (hashedCode !== user.emailVerification.code) {
        user.emailVerification.attempts = (user.emailVerification.attempts || 0) + 1;
        await user.save();
        res.status(401).json({ success: false, message: "Incorrect verification code" });
        return;
      }

      // Clear OTP
      user.emailVerification = undefined as any;
      await user.save();

      // Check wallet
      if (!user.generatedWallet?.address || user.generatedWallet.provider !== "local") {
        res.status(400).json({ success: false, message: "No local wallet found" });
        return;
      }

      if (!user.generatedWallet.encryptedPrivateKey) {
        res.status(400).json({ success: false, message: "Wallet key not available" });
        return;
      }

      // Decrypt private key and create signer
      const { ethers } = await import("ethers");
      const privateKey = decryptPrivateKey(user.generatedWallet.encryptedPrivateKey);
      const walletChain = getUserWalletChain(user);
      const chainConfigs: Record<string, string> = {
        avalancheFuji: "https://api.avax-test.network/ext/bc/C/rpc",
        avalanche: process.env.AVALANCHE_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
      };
      const rpcUrl = chainConfigs[walletChain] || chainConfigs["avalancheFuji"];
      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const wallet = new ethers.Wallet(privateKey, provider);

      let txHash: string;
      const explorerBase = walletChain === "avalanche"
        ? "https://snowtrace.io/tx/"
        : "https://testnet.snowtrace.io/tx/";

      switch (tokenType) {
        case "avax": {
          const tx = await wallet.sendTransaction({
            to,
            value: ethers.parseEther(amount),
          });
          await tx.wait(1);
          txHash = tx.hash;
          break;
        }

        case "usdt": {
          const usdtAddresses: Record<string, string> = {
            avalancheFuji: "0xb64808c1Aaf5374794aE91C7C6331f48367fec32",
            avalanche: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7",
          };
          const usdtAddr = usdtAddresses[walletChain];
          if (!usdtAddr) {
            res.status(400).json({ success: false, message: "USDT not available on this chain" });
            return;
          }
          const erc20 = new ethers.Contract(
            usdtAddr,
            ["function transfer(address to, uint256 amount) returns (bool)"],
            wallet,
          );
          const tx = await erc20.transfer(to, ethers.parseUnits(amount, 6));
          await tx.wait(1);
          txHash = tx.hash;
          break;
        }

        case "momai": {
          const momaiAddr = walletChain === "avalanche"
            ? process.env.MOMAI_TOKEN_ADDRESS_AVALANCHE
            : process.env.MOMAI_TOKEN_ADDRESS_AVALANCHE_FUJI;
          if (!momaiAddr) {
            res.status(400).json({ success: false, message: "MOMAI token not configured on this chain" });
            return;
          }
          const erc20 = new ethers.Contract(
            momaiAddr,
            ["function transfer(address to, uint256 amount) returns (bool)"],
            wallet,
          );
          const tx = await erc20.transfer(to, ethers.parseEther(amount));
          await tx.wait(1);
          txHash = tx.hash;
          break;
        }

        case "nft": {
          const nftAddr = walletChain === "avalanche"
            ? process.env.NFT_CONTRACT_ADDRESS_AVALANCHE
            : process.env.NFT_CONTRACT_ADDRESS_AVALANCHE_FUJI;
          if (!nftAddr) {
            res.status(400).json({ success: false, message: "NFT contract not configured on this chain" });
            return;
          }
          const nftTokenId = tokenId || parseInt(amount);
          if (!nftTokenId || isNaN(nftTokenId)) {
            res.status(400).json({ success: false, message: "Invalid token ID" });
            return;
          }
          const erc721 = new ethers.Contract(
            nftAddr,
            ["function transferFrom(address from, address to, uint256 tokenId) external"],
            wallet,
          );
          const tx = await erc721.transferFrom(user.generatedWallet.address, to, nftTokenId);
          await tx.wait(1);
          txHash = tx.hash;
          break;
        }

        default:
          res.status(400).json({ success: false, message: "Invalid token type" });
          return;
      }

      console.log(`[Wallet Send] User ${userId} sent ${amount} ${tokenType} to ${to} — tx: ${txHash}`);

      res.json({
        success: true,
        message: "Transfer successful",
        data: {
          txHash,
          explorer: `${explorerBase}${txHash}`,
        },
      });
    } catch (error: any) {
      console.error("Wallet send error:", error);
      const message = error?.reason || error?.message || "Transfer failed";
      res.status(500).json({
        success: false,
        message: message.includes("insufficient funds") ? "Insufficient balance for transfer and gas" : message,
      });
    }
  },
);

// ==================== AI SETTINGS ====================

// Get AI settings (without the actual API key)
router.get(
  "/me/ai-settings",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id).select(
        "+aiSettings.apiKey",
      );

      const hasApiKey = !!user?.aiSettings?.apiKey;

      res.json({
        success: true,
        data: {
          provider: user?.aiSettings?.provider || "openai",
          hasApiKey,
          model: user?.aiSettings?.model,
          openaiModel: user?.aiSettings?.openaiModel || "gpt-4-turbo-preview",
          anthropicModel:
            user?.aiSettings?.anthropicModel || "claude-3-sonnet-20240229",
          googleModel: user?.aiSettings?.googleModel || "gemini-pro",
        },
      });
    } catch (error) {
      console.error("Get AI settings error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching AI settings",
      });
    }
  },
);

// Update AI settings
router.put(
  "/me/ai-settings",
  [
    body("provider")
      .optional()
      .isIn(["openai", "anthropic", "google"])
      .withMessage("Provider must be openai, anthropic, or google"),
    body("apiKey").optional().isString(),
    body("model").optional().isString(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { provider, apiKey, model } = req.body;

      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      // Initialize aiSettings if it doesn't exist
      if (!user.aiSettings) {
        user.aiSettings = {
          provider: "openai",
        };
      }

      if (provider) {
        user.aiSettings.provider = provider as AIProvider;
      }

      if (apiKey) {
        // Encrypt the API key before storing
        user.aiSettings.apiKey = encryptApiKey(apiKey);
      }

      if (model) {
        user.aiSettings.model = model;
        // Also update the provider-specific model
        if (user.aiSettings.provider === "openai") {
          user.aiSettings.openaiModel = model;
        } else if (user.aiSettings.provider === "anthropic") {
          user.aiSettings.anthropicModel = model;
        } else if (user.aiSettings.provider === "google") {
          user.aiSettings.googleModel = model;
        }
      }

      await user.save();

      res.json({
        success: true,
        message: "AI settings updated",
        data: {
          provider: user.aiSettings.provider,
          hasApiKey: !!user.aiSettings.apiKey,
          model: user.aiSettings.model,
        },
      });
    } catch (error) {
      console.error("Update AI settings error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating AI settings",
      });
    }
  },
);

// Delete API key
router.delete(
  "/me/ai-settings/api-key",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      if (user.aiSettings) {
        user.aiSettings.apiKey = undefined;
        await user.save();
      }

      res.json({
        success: true,
        message: "API key removed",
      });
    } catch (error) {
      console.error("Delete API key error:", error);
      res.status(500).json({
        success: false,
        message: "Error removing API key",
      });
    }
  },
);

// Validate API key by making a test call
router.post(
  "/me/ai-settings/validate",
  [
    body("provider")
      .isIn(["openai", "anthropic", "google"])
      .withMessage("Provider is required"),
    body("apiKey").notEmpty().withMessage("API key is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { provider, apiKey } = req.body;

      let isValid = false;
      let error = "";

      if (provider === "openai") {
        try {
          const response = await fetch("https://api.openai.com/v1/models", {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          isValid = response.ok;
          if (!isValid) {
            const data = (await response.json()) as {
              error?: { message?: string };
            };
            error = data.error?.message || "Invalid API key";
          }
        } catch (e: any) {
          error = e.message;
        }
      } else if (provider === "anthropic") {
        try {
          const response = await fetch(
            "https://api.anthropic.com/v1/messages",
            {
              method: "POST",
              headers: {
                "x-api-key": apiKey,
                "anthropic-version": "2023-06-01",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                model: "claude-3-haiku-20240307",
                max_tokens: 1,
                messages: [{ role: "user", content: "Hi" }],
              }),
            },
          );
          // Anthropic returns 200 for valid keys, or specific error codes
          isValid = response.ok || response.status === 400; // 400 might be for invalid request but valid key
          if (!isValid) {
            const data = (await response.json()) as {
              error?: { message?: string };
            };
            error = data.error?.message || "Invalid API key";
          }
        } catch (e: any) {
          error = e.message;
        }
      } else if (provider === "google") {
        try {
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1/models?key=${apiKey}`,
          );
          isValid = response.ok;
          if (!isValid) {
            const data = (await response.json()) as {
              error?: { message?: string };
            };
            error = data.error?.message || "Invalid API key";
          }
        } catch (e: any) {
          error = e.message;
        }
      }

      res.json({
        success: true,
        data: {
          isValid,
          error: isValid ? undefined : error,
        },
      });
    } catch (error: any) {
      console.error("Validate API key error:", error);
      res.status(500).json({
        success: false,
        message: "Error validating API key",
      });
    }
  },
);

// ==================== TWILIO SETTINGS ====================

// Get Twilio settings
router.get(
  "/me/twilio-settings",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id).select(
        "+twilioSettings.accountSid +twilioSettings.authToken",
      );

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      res.json({
        success: true,
        data: {
          hasAccountSid: !!user.twilioSettings?.accountSid,
          hasAuthToken: !!user.twilioSettings?.authToken,
          phoneNumber: user.twilioSettings?.phoneNumber || null,
        },
      });
    } catch (error) {
      console.error("Get Twilio settings error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching Twilio settings",
      });
    }
  },
);

// Update Twilio settings
router.put(
  "/me/twilio-settings",
  [
    body("accountSid").optional().isString(),
    body("authToken").optional().isString(),
    body("phoneNumber").optional().isString(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { accountSid, authToken, phoneNumber } = req.body;

      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      if (!user.twilioSettings) {
        user.twilioSettings = {};
      }

      if (accountSid) {
        user.twilioSettings.accountSid = encryptApiKey(accountSid);
      }

      if (authToken) {
        user.twilioSettings.authToken = encryptApiKey(authToken);
      }

      if (phoneNumber !== undefined) {
        user.twilioSettings.phoneNumber = phoneNumber;
      }

      await user.save();

      res.json({
        success: true,
        message: "Twilio settings updated",
        data: {
          hasAccountSid: !!user.twilioSettings?.accountSid,
          hasAuthToken: !!user.twilioSettings?.authToken,
          phoneNumber: user.twilioSettings?.phoneNumber || null,
        },
      });
    } catch (error) {
      console.error("Update Twilio settings error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating Twilio settings",
      });
    }
  },
);

// Delete Twilio settings
router.delete(
  "/me/twilio-settings",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      user.twilioSettings = undefined;
      await user.save();

      res.json({
        success: true,
        message: "Twilio settings removed",
      });
    } catch (error) {
      console.error("Delete Twilio settings error:", error);
      res.status(500).json({
        success: false,
        message: "Error removing Twilio settings",
      });
    }
  },
);

// Validate Twilio credentials
router.post(
  "/me/twilio-settings/validate",
  [
    body("accountSid").notEmpty().withMessage("Account SID is required"),
    body("authToken").notEmpty().withMessage("Auth Token is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { accountSid, authToken } = req.body;

      // Try to fetch account info to validate credentials
      const twilio = require("twilio");
      const client = twilio(accountSid, authToken);

      try {
        const account = await client.api.accounts(accountSid).fetch();
        res.json({
          success: true,
          data: {
            isValid: true,
            accountName: account.friendlyName,
          },
        });
      } catch (twilioError: any) {
        res.json({
          success: true,
          data: {
            isValid: false,
            error: twilioError.message || "Invalid credentials",
          },
        });
      }
    } catch (error) {
      console.error("Validate Twilio credentials error:", error);
      res.status(500).json({
        success: false,
        message: "Error validating Twilio credentials",
      });
    }
  },
);

export default router;

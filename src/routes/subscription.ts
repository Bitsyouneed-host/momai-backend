import express, { Request, Response } from "express";
import { body } from "express-validator";
import axios from "axios";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";
import User, { SUBSCRIPTION_LIMITS, SubscriptionTier } from "../models/User";
import config from "../config/env";

// RevenueCat API configuration
const REVENUECAT_API_KEY = process.env.REVENUECAT_API_KEY;
const REVENUECAT_API_URL = "https://api.revenuecat.com/v1";
import {
  verifyUSDTTransfer,
  verifyNativeTransfer,
  getExpectedPrice,
  getExpectedPriceUSD,
  isBlockchainConfigured,
  CHAINS,
  PAYMENT_WALLET,
} from "../services/blockchain";
import { getAVAXPrice } from "../services/chainlinkOracle";
import { decryptPrivateKey } from "../utils/wallet";
import {
  mintSeasonPass,
  isNFTMintingConfigured,
  getSeasonPassForWallet,
  hasValidSeasonPass,
} from "../services/nftMinting";
import {
  getTokenBalance,
  isTokenConfigured,
  getTokenInfo,
  mintTokens,
  sendGas,
  TOKENS_PER_TIER,
} from "../services/momaiToken";
import { getUserWalletAddress, getUserWalletChain } from "../utils/wallet";
import Transaction from "../models/Transaction";

// Gas amount to send with Apple subscriptions (enough for a few token transfers)
const APPLE_SUB_GAS_AVAX = "0.001";

const router = express.Router();

// ==================== WEBHOOK (NO AUTH) ====================
// This must be BEFORE the authenticate middleware

// Handle RevenueCat webhook - NO AUTH REQUIRED
// RevenueCat calls this endpoint directly from their servers
router.post(
  "/webhook/revenuecat",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const event = req.body;

      // Log webhook for debugging
      console.log("RevenueCat webhook received:", {
        type: event.event?.type,
        app_user_id: event.event?.app_user_id,
        product_id: event.event?.product_id,
      });

      // RevenueCat webhook format: { api_version, event: { ... } }
      const eventData = event.event;
      if (!eventData) {
        console.warn("RevenueCat webhook missing event data");
        res.status(200).json({ success: true });
        return;
      }

      const userId = eventData.app_user_id;

      // Try to find user by revenueCatId or _id
      let user = await User.findOne({ revenueCatId: userId });
      if (!user) {
        user = await User.findById(userId);
      }

      if (!user) {
        console.warn(`RevenueCat webhook: user not found for ${userId}`);
        res.status(200).json({ success: true }); // Return 200 to not retry
        return;
      }

      // Initialize subscription if not exists
      if (!user.subscription) {
        user.subscription = {
          tier: "free",
          status: "active",
          paymentProvider: "none",
          callUsage: {
            used: 0,
            limit: 0,
            bonusCalls: 0,
            resetDate: new Date(),
          },
        };
      }

      const eventType = eventData.type;
      console.log(
        `Processing RevenueCat event: ${eventType} for user ${user._id}`,
      );

      switch (eventType) {
        case "INITIAL_PURCHASE":
        case "RENEWAL":
        case "PRODUCT_CHANGE":
        case "UNCANCELLATION":
          const productId = eventData.product_id || "";
          const tier: SubscriptionTier = productId.includes("proplus")
            ? "pro_plus"
            : "pro";
          const limits = SUBSCRIPTION_LIMITS[tier];

          user.subscription.tier = tier;
          user.subscription.status = "active";
          user.subscription.paymentProvider = "apple";
          user.subscription.currentPeriodStart = eventData.purchased_at_ms
            ? new Date(eventData.purchased_at_ms)
            : new Date();
          user.subscription.currentPeriodEnd = eventData.expiration_at_ms
            ? new Date(eventData.expiration_at_ms)
            : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
          user.subscription.callUsage = {
            ...user.subscription.callUsage,
            limit: limits.callsPerMonth,
          };
          console.log(
            `Subscription activated/renewed: ${tier} until ${user.subscription.currentPeriodEnd}`,
          );
          break;

        case "CANCELLATION":
          user.subscription.status = "cancelled";
          user.subscription.cancelledAt = new Date();
          console.log(`Subscription cancelled for user ${user._id}`);
          break;

        case "EXPIRATION":
          user.subscription.tier = "free";
          user.subscription.status = "expired";
          user.subscription.callUsage = {
            ...user.subscription.callUsage,
            limit: 0,
          };
          console.log(`Subscription expired for user ${user._id}`);
          break;

        case "BILLING_ISSUE":
          user.subscription.status = "past_due";
          console.log(`Billing issue for user ${user._id}`);
          break;

        default:
          console.log(`Unhandled RevenueCat event type: ${eventType}`);
      }

      await user.save();
      res.status(200).json({ success: true });
    } catch (error) {
      console.error("RevenueCat webhook error:", error);
      // Return 200 anyway to prevent retries that will also fail
      res.status(200).json({ success: false, error: "Internal error" });
    }
  },
);

// All routes below require authentication
router.use(authenticate);

// ==================== SUBSCRIPTION INFO ====================

// Get current subscription status
router.get("/status", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user!._id);

    if (!user) {
      res.status(404).json({ success: false, message: "User not found" });
      return;
    }

    let subscription = user.subscription || {
      tier: "free",
      status: "active",
      paymentProvider: "none",
      callUsage: { used: 0, limit: 0, bonusCalls: 0, resetDate: new Date() },
    };

    // Accept wallet address from query param (for external wallets the backend doesn't know about)
    const queryWallet = req.query.wallet as string | undefined;
    if (queryWallet && /^0x[a-fA-F0-9]{40}$/.test(queryWallet)) {
      // Save external wallet address to user record if not already set
      if (!user.walletAddress) {
        user.walletAddress = queryWallet;
        await user.save();
        console.log(
          `[subscription/status] Saved external wallet ${queryWallet} to user ${user.email}`,
        );
      }
    }

    // Check user.walletAddress (for external wallets), generatedWallet.address (for email users), or subscription.walletAddress
    const walletAddress =
      queryWallet ||
      user.walletAddress ||
      user.generatedWallet?.address ||
      subscription.walletAddress;

    // Check on-chain NFT ownership — always check if wallet exists
    let seasonPass = null;
    console.log(
      `[subscription/status] User ${user.email}: tier=${subscription.tier}, wallet=${walletAddress || "NONE"}, nftTokenId=${subscription.nftTokenId || "NONE"}`,
    );
    if (walletAddress) {
      try {
        seasonPass = await getSeasonPassForWallet(walletAddress);
        console.log(
          `[subscription/status] On-chain check result for ${walletAddress}:`,
          seasonPass
            ? `tokenId=${seasonPass.tokenId}, tier=${seasonPass.tierName}, valid=${seasonPass.isValid}`
            : "no pass found",
        );
        if (seasonPass && seasonPass.isValid) {
          const tierName = seasonPass.tierName as SubscriptionTier;
          // Only mint tokens if we haven't already recorded this NFT
          const alreadyRecorded =
            subscription.nftTokenId === seasonPass.tokenId;

          // Update subscription to reflect on-chain state
          user.subscription = {
            ...subscription,
            tier: tierName,
            status: "active",
            paymentProvider: "crypto",
            currentPeriodStart: seasonPass.startDate,
            currentPeriodEnd: seasonPass.expiresAt,
            nftTokenId: seasonPass.tokenId,
            nftChain: seasonPass.chain,
            callUsage: subscription.callUsage || {
              used: 0,
              limit: SUBSCRIPTION_LIMITS[tierName]?.callsPerMonth || 30,
              bonusCalls: 0,
              resetDate: new Date(),
            },
          };
          if (!subscription.callUsage?.limit) {
            user.subscription.callUsage.limit =
              SUBSCRIPTION_LIMITS[tierName]?.callsPerMonth || 30;
          }

          // Save FIRST to prevent duplicate mints from concurrent requests
          await user.save();

          // Mint MOMAI tokens only once per NFT
          if (!alreadyRecorded) {
            console.log(
              `[subscription/status] New NFT discovered (prev=${subscription.nftTokenId || "NONE"}, new=${seasonPass.tokenId})`,
            );
            if (isTokenConfigured()) {
              const tokenAmount = TOKENS_PER_TIER[tierName] || 30;
              console.log(
                `[subscription/status] Minting ${tokenAmount} MOMAI tokens to ${walletAddress}`,
              );
              try {
                const tokenResult = await mintTokens(
                  walletAddress,
                  tokenAmount,
                );
                if (tokenResult.success) {
                  console.log(
                    `[subscription/status] MOMAI tokens minted: ${tokenAmount}, txHash: ${tokenResult.txHash}`,
                  );
                } else {
                  console.error(
                    `[subscription/status] Failed to mint MOMAI tokens: ${tokenResult.error}`,
                  );
                }
              } catch (tokenError) {
                console.error(
                  `[subscription/status] Token mint error:`,
                  tokenError,
                );
              }
            } else {
              console.error(
                `[subscription/status] Token NOT configured, cannot mint MOMAI tokens`,
              );
            }
          } else {
            console.log(
              `[subscription/status] NFT ${seasonPass.tokenId} already recorded, skipping token mint`,
            );
          }

          subscription = user.subscription;
        }
      } catch (error) {
        console.error(
          `[subscription/status] Failed to check on-chain season pass:`,
          error,
        );
      }
    } else {
      console.log(
        `[subscription/status] No wallet address found, skipping on-chain check`,
      );
    }

    const tierLimits =
      SUBSCRIPTION_LIMITS[subscription.tier as SubscriptionTier];
    const totalCallsAvailable =
      (subscription.callUsage?.limit || 0) +
      (subscription.callUsage?.bonusCalls || 0);
    const callsRemaining = Math.max(
      0,
      totalCallsAvailable - (subscription.callUsage?.used || 0),
    );

    // Get MOMAI token balance if token system is configured
    let tokenBalance = 0;
    let tokenInfo = null;

    if (isTokenConfigured() && walletAddress) {
      tokenBalance = await getTokenBalance(walletAddress);
      tokenInfo = getTokenInfo();
      console.log(
        `[subscription/status] Token balance for ${walletAddress}: ${tokenBalance}`,
      );
    }

    res.json({
      success: true,
      data: {
        tier: subscription.tier,
        status: subscription.status,
        paymentProvider: subscription.paymentProvider,
        canUsePlatformAI: tierLimits.canUsePlatformAI,
        calls: {
          used: subscription.callUsage?.used || 0,
          limit: subscription.callUsage?.limit || 0,
          bonus: subscription.callUsage?.bonusCalls || 0,
          remaining: callsRemaining,
          resetDate: subscription.callUsage?.resetDate,
        },
        seasonPass: seasonPass
          ? {
              tokenId: seasonPass.tokenId,
              tier: seasonPass.tierName,
              isValid: seasonPass.isValid,
              expiresAt: seasonPass.expiresAt,
              daysRemaining: seasonPass.daysRemaining,
            }
          : null,
        // MOMAI token info
        tokens: {
          balance: tokenBalance,
          useTokenSystem: isTokenConfigured() && !!walletAddress,
          tokenInfo,
        },
        currentPeriod: {
          start: subscription.currentPeriodStart,
          end: subscription.currentPeriodEnd,
        },
        isByok: subscription.tier === "free" && !!user.aiSettings?.apiKey,
      },
    });
  } catch (error) {
    console.error("Get subscription status error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error fetching subscription" });
  }
});

// Get available plans
router.get("/plans", async (_req: Request, res: Response): Promise<void> => {
  try {
    const plans = [
      {
        id: "free",
        name: "Free (BYOK)",
        description: "Bring your own API keys",
        priceApple: 0,
        priceCrypto: 0,
        callsPerMonth: 0,
        features: [
          "Unlimited calls (use your own API)",
          "Bring your own Twilio",
          "Calendar sync",
          "Manual appointments",
        ],
      },
      {
        id: "pro",
        name: "Pro",
        description: "30 AI calls per month",
        priceApple: 34.99,
        priceCrypto: 29.0,
        callsPerMonth: 30,
        features: [
          "30 AI calls/month included",
          "We handle AI & Twilio",
          "No API keys needed",
          "SMS reminders",
          "Priority support",
        ],
        appleProductId: "com.blakesitsolutions.momai.pro.monthly",
        cryptoPrice: "29000000", // 29.00 USDT (6 decimals)
      },
      {
        id: "pro_plus",
        name: "Pro+",
        description: "75 AI calls per month",
        priceApple: 84.99,
        priceCrypto: 72.0,
        callsPerMonth: 75,
        features: [
          "75 AI calls/month included",
          "Everything in Pro",
          "Call recordings",
          "Detailed transcripts",
        ],
        appleProductId: "com.blakesitsolutions.momai.proplus.monthly",
        cryptoPrice: "72000000", // 72.00 USDT
      },
    ];

    const callPacks = [
      {
        id: "calls_10",
        name: "10 Call Pack",
        calls: 10,
        priceApple: 12.99,
        priceCrypto: 10.0,
        appleProductId: "com.blakesitsolutions.momai.calls.10",
        cryptoPrice: "10000000", // 10.00 USDT
      },
      {
        id: "calls_25",
        name: "25 Call Pack",
        calls: 25,
        priceApple: 29.99,
        priceCrypto: 24.0,
        appleProductId: "com.blakesitsolutions.momai.calls.25",
        cryptoPrice: "24000000", // 24.00 USDT
      },
    ];

    res.json({
      success: true,
      data: {
        plans,
        callPacks,
        acceptedCrypto: ["USDT", "AVAX"],
        cryptoNetworks: ["avalanche"],
        supportedTokenTypes: ["usdt", "native"],
      },
    });
  } catch (error) {
    console.error("Get plans error:", error);
    res.status(500).json({ success: false, message: "Error fetching plans" });
  }
});

// ==================== CRYPTO PRICE (CHAINLINK) ====================

// Get current crypto prices (public endpoint)
router.get("/crypto/price", async (_req: Request, res: Response): Promise<void> => {
  try {
    const avaxPrice = await getAVAXPrice();
    res.json({
      success: true,
      data: {
        avaxPrice,
        updatedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Get crypto price error:", error);
    res.status(500).json({ success: false, message: "Error fetching price" });
  }
});

// ==================== REVENUECAT (APPLE IAP) ====================

// Helper function to verify receipt with RevenueCat
async function verifyWithRevenueCat(
  userId: string,
  receiptData: string,
  productId?: string,
): Promise<{
  success: boolean;
  tier?: SubscriptionTier;
  expiresAt?: Date;
  error?: string;
}> {
  if (!REVENUECAT_API_KEY) {
    console.warn(
      "RevenueCat API key not configured, using fallback verification",
    );
    // Fallback: trust client (not recommended for production)
    const tierMap: Record<string, SubscriptionTier> = {
      "com.blakesitsolutions.momai.pro.monthly": "pro",
      "com.blakesitsolutions.momai.proplus.monthly": "pro_plus",
    };
    return {
      success: true,
      tier: tierMap[productId || ""] || "pro",
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    };
  }

  try {
    // Post receipt to RevenueCat to create/update subscriber
    const response = await axios.post(
      `${REVENUECAT_API_URL}/receipts`,
      {
        app_user_id: userId,
        fetch_token: receiptData,
        product_id: productId,
      },
      {
        headers: {
          Authorization: `Bearer ${REVENUECAT_API_KEY}`,
          "Content-Type": "application/json",
          "X-Platform": "ios",
        },
      },
    );

    const subscriber = response.data.subscriber;
    const entitlements = subscriber?.entitlements;

    // Check for active entitlements
    // RevenueCat uses entitlement identifiers - we'll check for "pro" or "proplus"
    let tier: SubscriptionTier = "free";
    let expiresAt: Date | undefined;

    if (entitlements) {
      // Check for Pro+ first (higher tier)
      if (
        entitlements.proplus?.is_active ||
        entitlements["pro_plus"]?.is_active
      ) {
        tier = "pro_plus";
        expiresAt = new Date(
          entitlements.proplus?.expires_date ||
            entitlements["pro_plus"]?.expires_date,
        );
      } else if (entitlements.pro?.is_active) {
        tier = "pro";
        expiresAt = new Date(entitlements.pro?.expires_date);
      }
    }

    // Also check subscriptions directly if entitlements aren't set up
    const subscriptions = subscriber?.subscriptions;
    if (tier === "free" && subscriptions) {
      for (const [productId, sub] of Object.entries(subscriptions) as [
        string,
        any,
      ][]) {
        if (sub.is_active) {
          if (productId.includes("proplus")) {
            tier = "pro_plus";
            expiresAt = new Date(sub.expires_date);
          } else if (productId.includes("pro")) {
            tier = "pro";
            expiresAt = new Date(sub.expires_date);
          }
        }
      }
    }

    console.log(
      `RevenueCat verification: userId=${userId}, tier=${tier}, expiresAt=${expiresAt}`,
    );

    return {
      success: tier !== "free",
      tier,
      expiresAt,
    };
  } catch (error: any) {
    console.error(
      "RevenueCat API error:",
      error.response?.data || error.message,
    );
    return {
      success: false,
      error: error.response?.data?.message || error.message,
    };
  }
}

// Verify and activate Apple subscription
router.post(
  "/apple/verify",
  [
    body("receiptData").notEmpty().withMessage("Receipt data is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { receiptData, productId } = req.body;
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Verify receipt with RevenueCat
      const verification = await verifyWithRevenueCat(
        user._id.toString(),
        receiptData,
        productId,
      );

      if (!verification.success) {
        res.status(400).json({
          success: false,
          message: verification.error || "Could not verify purchase",
        });
        return;
      }

      const tier = verification.tier || "pro";
      const limits = SUBSCRIPTION_LIMITS[tier];

      user.subscription = {
        ...user.subscription,
        tier,
        status: "active",
        paymentProvider: "apple",
        startDate: user.subscription?.startDate || new Date(),
        currentPeriodStart: new Date(),
        currentPeriodEnd:
          verification.expiresAt ||
          new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        callUsage: {
          used: user.subscription?.callUsage?.used || 0,
          limit: limits.callsPerMonth,
          bonusCalls: user.subscription?.callUsage?.bonusCalls || 0,
          resetDate: getNextMonthReset(),
        },
      };

      // Store RevenueCat user ID for webhook handling
      user.subscription.revenueCatId = user._id.toString();

      // Store Apple transaction ID if provided
      if (productId) {
        user.subscription.appleOriginalTransactionId = productId;
      }

      await user.save();

      console.log(
        `Apple subscription activated: userId=${user._id}, tier=${tier}`,
      );

      // Mint MOMAI tokens and send gas to user's wallet
      let tokensMinted: number | undefined;
      let tokensTxHash: string | undefined;
      let gasSent: string | undefined;
      let gasTxHash: string | undefined;

      const walletAddress = getUserWalletAddress(user);

      if (walletAddress && isTokenConfigured()) {
        // Calculate tokens based on tier
        const tokenAmount = TOKENS_PER_TIER[tier] || 30;

        console.log(
          `[Apple Sub] Minting ${tokenAmount} MOMAI tokens to ${walletAddress}`,
        );

        // Mint tokens
        const tokenResult = await mintTokens(walletAddress, tokenAmount);
        if (tokenResult.success) {
          tokensMinted = tokenAmount;
          tokensTxHash = tokenResult.txHash;
          console.log(
            `[Apple Sub] MOMAI tokens minted: ${tokenAmount}, txHash: ${tokenResult.txHash}`,
          );

          // Record token mint transaction
          await Transaction.create({
            userId: user._id,
            walletAddress: walletAddress.toLowerCase(),
            type: "token_mint",
            status: "confirmed",
            txHash: tokenResult.txHash,
            chain: "avalancheFuji",
            chainId: 43113,
            tokenAmount: tokenAmount,
            tokenSymbol: "MOMAI",
            description: `Apple subscription (${tier}): Received ${tokenAmount} MOMAI tokens`,
            confirmedAt: new Date(),
          });
        } else {
          console.error(
            `[Apple Sub] Failed to mint MOMAI tokens: ${tokenResult.error}`,
          );
        }

        // Send gas for token transfers
        console.log(
          `[Apple Sub] Sending ${APPLE_SUB_GAS_AVAX} AVAX gas to ${walletAddress}`,
        );

        const gasResult = await sendGas(walletAddress, APPLE_SUB_GAS_AVAX);
        if (gasResult.success) {
          gasSent = APPLE_SUB_GAS_AVAX;
          gasTxHash = gasResult.txHash;
          console.log(
            `[Apple Sub] Gas sent: ${APPLE_SUB_GAS_AVAX} AVAX, txHash: ${gasResult.txHash}`,
          );

          // Record gas transaction
          await Transaction.create({
            userId: user._id,
            walletAddress: walletAddress.toLowerCase(),
            type: "gas_send",
            status: "confirmed",
            txHash: gasResult.txHash,
            chain: "avalancheFuji",
            chainId: 43113,
            amountFormatted: `${APPLE_SUB_GAS_AVAX} AVAX`,
            tokenSymbol: "AVAX",
            description: `Apple subscription: Received ${APPLE_SUB_GAS_AVAX} AVAX for gas`,
            confirmedAt: new Date(),
          });
        } else {
          console.error(`[Apple Sub] Failed to send gas: ${gasResult.error}`);
        }
      } else {
        console.warn(
          `[Apple Sub] No wallet address for user ${user._id} or token not configured, skipping token mint`,
        );
      }

      res.json({
        success: true,
        message: "Subscription activated",
        data: {
          tier: user.subscription.tier,
          status: user.subscription.status,
          expiresAt: user.subscription.currentPeriodEnd,
          tokensMinted,
          tokensTxHash,
          gasSent,
          gasTxHash,
        },
      });
    } catch (error) {
      console.error("Apple verify error:", error);
      res
        .status(500)
        .json({ success: false, message: "Error verifying purchase" });
    }
  },
);

// Verify crypto payment and activate subscription
router.post(
  "/crypto/verify",
  [
    body("txHash").notEmpty().withMessage("Transaction hash is required"),
    body("planId").notEmpty().withMessage("Plan ID is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        txHash,
        planId,
        network = "ethereum",
        tokenType = "usdt",
        tokenSymbol,
      } = req.body;
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Check if this transaction was already used
      if (user.subscription?.lastCryptoPaymentTx === txHash) {
        res.status(400).json({
          success: false,
          message: "This transaction has already been used",
        });
        return;
      }

      const tier = planId === "pro_plus" ? "pro_plus" : "pro";

      let verification;

      if (tokenType === "native") {
        // Verify native token (AVAX) payment
        const symbol = tokenSymbol || getDefaultTokenSymbol(network);
        verification = await verifyNativeTransfer(
          txHash,
          network,
          tier,
          symbol,
        );
        console.log(
          `Verifying native token payment: ${txHash} with ${symbol} on ${network}`,
        );
      } else {
        // Verify USDT payment
        const expectedAmount = getExpectedPrice(tier);
        verification = await verifyUSDTTransfer(
          txHash,
          network,
          expectedAmount,
        );
        console.log(`Verifying USDT payment: ${txHash} on ${network}`);
      }

      if (!verification.verified) {
        console.error(`Payment verification failed: ${verification.error}`);
        res.status(400).json({
          success: false,
          message: verification.error || "Payment verification failed",
          data: { verified: false },
        });
        return;
      }

      console.log(
        `Payment verified: ${txHash} for ${tier} on ${network} (${tokenType})`,
      );

      const limits = SUBSCRIPTION_LIMITS[tier as SubscriptionTier];

      const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      user.subscription = {
        ...user.subscription,
        tier: tier as SubscriptionTier,
        status: "active",
        paymentProvider: "crypto",
        lastCryptoPaymentTx: txHash,
        startDate: new Date(),
        currentPeriodStart: new Date(),
        currentPeriodEnd: periodEnd,
        callUsage: {
          used: user.subscription?.callUsage?.used || 0,
          limit: limits.callsPerMonth,
          bonusCalls: user.subscription?.callUsage?.bonusCalls || 0,
          resetDate: getNextMonthReset(),
        },
      };

      // Mint NFT Season Pass if wallet is linked and minting is configured
      let nftResult = null;
      console.log(`[NFT/Token] Checking minting conditions...`);
      console.log(
        `[NFT/Token] Wallet address: ${user.subscription.walletAddress}`,
      );
      console.log(
        `[NFT/Token] NFT minting configured: ${isNFTMintingConfigured()}`,
      );
      console.log(`[NFT/Token] Token configured: ${isTokenConfigured()}`);

      if (user.subscription.walletAddress && isNFTMintingConfigured()) {
        try {
          console.log(
            `[NFT] Minting Season Pass NFT for ${user.subscription.walletAddress} on ${network}`,
          );
          nftResult = await mintSeasonPass(
            user.subscription.walletAddress,
            tier as "pro" | "pro_plus",
            periodEnd,
            network,
          );

          if (nftResult.success && nftResult.tokenId) {
            user.subscription.nftTokenId = nftResult.tokenId;
            user.subscription.nftMintTx = nftResult.txHash;
            user.subscription.nftChain = nftResult.chain || network;
            console.log(
              `[NFT] Season Pass minted on ${nftResult.chain}: tokenId=${nftResult.tokenId}, tx=${nftResult.txHash}`,
            );
            if (nftResult.tokensMinted) {
              console.log(
                `[Token] MOMAI tokens minted: ${nftResult.tokensMinted}, tx=${nftResult.tokensTxHash}`,
              );
            }
          } else {
            console.error(`[NFT] Minting failed: ${nftResult.error}`);
          }
        } catch (nftError) {
          // Don't fail the subscription if NFT minting fails
          console.error("[NFT] Minting exception:", nftError);
        }
      } else {
        console.log(
          `[NFT/Token] Skipping NFT mint - wallet: ${!!user.subscription.walletAddress}, nftConfigured: ${isNFTMintingConfigured()}`,
        );
      }

      await user.save();

      res.json({
        success: true,
        message: "Subscription activated via crypto",
        data: {
          verified: true,
          tier: user.subscription.tier,
          txHash,
          tokenType,
          subscription: {
            tier: user.subscription.tier,
            currentPeriodEnd: user.subscription.currentPeriodEnd,
          },
          nft: nftResult?.success
            ? {
                tokenId: nftResult.tokenId,
                txHash: nftResult.txHash,
                chain: nftResult.chain,
              }
            : null,
        },
      });
    } catch (error) {
      console.error("Crypto verify error:", error);
      res
        .status(500)
        .json({ success: false, message: "Error verifying payment" });
    }
  },
);

// Purchase call pack with crypto
router.post(
  "/crypto/buy-calls",
  [
    body("txHash").notEmpty().withMessage("Transaction hash is required"),
    body("packId").notEmpty().withMessage("Pack ID is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        txHash,
        packId,
        network = "ethereum",
        tokenType = "usdt",
        tokenSymbol,
      } = req.body;
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Check if this transaction was already used
      if (user.subscription?.lastCryptoPaymentTx === txHash) {
        res.status(400).json({
          success: false,
          message: "This transaction has already been used",
        });
        return;
      }

      const callPacks: Record<string, number> = {
        calls_10: 10,
        calls_25: 25,
      };

      const callsToAdd = callPacks[packId] || 0;

      if (callsToAdd === 0) {
        res.status(400).json({ success: false, message: "Invalid pack ID" });
        return;
      }

      let verification;

      if (tokenType === "native") {
        // Verify native token (AVAX) payment
        const symbol = tokenSymbol || getDefaultTokenSymbol(network);
        verification = await verifyNativeTransfer(
          txHash,
          network,
          packId,
          symbol,
        );
        console.log(
          `Verifying native call pack payment: ${txHash} with ${symbol} on ${network}`,
        );
      } else {
        // Verify USDT payment
        const expectedAmount = getExpectedPrice(packId);
        verification = await verifyUSDTTransfer(
          txHash,
          network,
          expectedAmount,
        );
        console.log(
          `Verifying USDT call pack payment: ${txHash} on ${network}`,
        );
      }

      if (!verification.verified) {
        console.error(
          `Call pack payment verification failed: ${verification.error}`,
        );
        res.status(400).json({
          success: false,
          message: verification.error || "Payment verification failed",
        });
        return;
      }

      console.log(
        `Call pack payment verified: ${txHash} for ${packId} on ${network} (${tokenType})`,
      );

      user.subscription.callUsage.bonusCalls += callsToAdd;
      user.subscription.lastCryptoPaymentTx = txHash;
      await user.save();

      res.json({
        success: true,
        message: `Added ${callsToAdd} bonus calls`,
        data: {
          callsAdded: callsToAdd,
          bonusCalls: user.subscription.callUsage.bonusCalls,
          txHash,
          tokenType,
        },
      });
    } catch (error) {
      console.error("Buy calls error:", error);
      res
        .status(500)
        .json({ success: false, message: "Error purchasing calls" });
    }
  },
);

// ==================== BACKEND-SIGNED CRYPTO PAYMENT ====================

// Pay for subscription using user's backend-managed wallet
// The backend decrypts the user's private key, signs and sends the transaction
router.post(
  "/crypto/pay",
  [
    body("planId")
      .isIn(["pro", "pro_plus"])
      .withMessage("Plan must be pro or pro_plus"),
    body("tokenType")
      .isIn(["native", "usdt"])
      .withMessage("Token type must be native or usdt"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { planId, tokenType } = req.body;

      // Get user with encrypted private key
      const user = await User.findById(req.user!._id).select(
        "+generatedWallet.encryptedPrivateKey",
      );

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Check for backend-managed wallet
      if (!user.generatedWallet?.encryptedPrivateKey) {
        res.status(400).json({
          success: false,
          message:
            "No backend-managed wallet found. Use an external wallet to pay.",
        });
        return;
      }

      const walletAddress = user.generatedWallet.address;
      const walletChain = getUserWalletChain(user);

      console.log(
        `[Crypto Pay] Starting payment: user=${user._id}, plan=${planId}, token=${tokenType}, chain=${walletChain}`,
      );

      const { ethers } = await import("ethers");

      // Get chain config
      const chainConfig = CHAINS[walletChain] || CHAINS["avalancheFuji"];
      const provider = new ethers.JsonRpcProvider(chainConfig.rpcUrl);

      // Decrypt private key and create wallet
      const privateKey = decryptPrivateKey(
        user.generatedWallet.encryptedPrivateKey,
      );
      const wallet = new ethers.Wallet(privateKey, provider);

      // Verify wallet address matches
      if (wallet.address.toLowerCase() !== walletAddress.toLowerCase()) {
        console.error(
          `[Crypto Pay] Wallet address mismatch: ${wallet.address} vs ${walletAddress}`,
        );
        res
          .status(500)
          .json({ success: false, message: "Wallet address mismatch" });
        return;
      }

      if (!PAYMENT_WALLET) {
        res.status(500).json({
          success: false,
          message: "Payment wallet not configured",
        });
        return;
      }

      let txHash: string;
      let amountFormatted: string;
      let tokenSymbol: string;

      if (tokenType === "native") {
        // Pay with native AVAX
        const avaxPrice = await getAVAXPrice();
        const priceUSD = getExpectedPriceUSD(planId);
        if (priceUSD === 0) {
          res
            .status(400)
            .json({ success: false, message: "Invalid plan ID" });
          return;
        }

        const avaxAmount = priceUSD / avaxPrice;
        // Add 2% buffer for price movement
        const avaxAmountWithBuffer = avaxAmount * 1.02;
        const valueWei = ethers.parseEther(avaxAmountWithBuffer.toFixed(8));

        // Check balance
        const balance = await provider.getBalance(wallet.address);
        const gasBuffer = ethers.parseEther("0.001");
        if (balance < valueWei + gasBuffer) {
          res.status(400).json({
            success: false,
            message: `Insufficient AVAX balance. Need ~${avaxAmountWithBuffer.toFixed(4)} AVAX + gas, have ${ethers.formatEther(balance)} AVAX`,
            data: {
              required: avaxAmountWithBuffer.toFixed(4),
              available: ethers.formatEther(balance),
            },
          });
          return;
        }

        console.log(
          `[Crypto Pay] Sending ${avaxAmountWithBuffer.toFixed(4)} AVAX ($${priceUSD}) to ${PAYMENT_WALLET}`,
        );

        // Send AVAX
        const tx = await wallet.sendTransaction({
          to: PAYMENT_WALLET,
          value: valueWei,
        });
        const receipt = await tx.wait();

        if (!receipt || receipt.status !== 1) {
          res.status(500).json({
            success: false,
            message: "Transaction failed on-chain",
            data: { txHash: tx.hash },
          });
          return;
        }

        txHash = tx.hash;
        amountFormatted = `${avaxAmountWithBuffer.toFixed(4)} AVAX`;
        tokenSymbol = "AVAX";

        console.log(`[Crypto Pay] AVAX sent: txHash=${txHash}`);
      } else {
        // Pay with USDT
        const usdtAddress = chainConfig.usdtAddress;
        if (!usdtAddress) {
          res.status(400).json({
            success: false,
            message: `USDT not available on ${chainConfig.name}`,
          });
          return;
        }

        const expectedAmount = getExpectedPrice(planId);
        if (expectedAmount === 0) {
          res
            .status(400)
            .json({ success: false, message: "Invalid plan ID" });
          return;
        }

        // Check USDT balance
        const erc20ABI = [
          "function balanceOf(address) view returns (uint256)",
          "function transfer(address to, uint256 amount) returns (bool)",
        ];
        const usdtContract = new ethers.Contract(
          usdtAddress,
          erc20ABI,
          wallet,
        );
        const usdtBalance = await usdtContract.balanceOf(wallet.address);

        if (usdtBalance < BigInt(expectedAmount)) {
          const needed = (expectedAmount / 1e6).toFixed(2);
          const have = (Number(usdtBalance) / 1e6).toFixed(2);
          res.status(400).json({
            success: false,
            message: `Insufficient USDT balance. Need ${needed} USDT, have ${have} USDT`,
            data: { required: needed, available: have },
          });
          return;
        }

        // Check gas balance for the ERC20 transfer
        const gasBalance = await provider.getBalance(wallet.address);
        if (gasBalance < ethers.parseEther("0.001")) {
          res.status(400).json({
            success: false,
            message: `Insufficient AVAX for gas. Need at least 0.001 AVAX.`,
          });
          return;
        }

        console.log(
          `[Crypto Pay] Sending ${(expectedAmount / 1e6).toFixed(2)} USDT to ${PAYMENT_WALLET}`,
        );

        // Send USDT
        const tx = await usdtContract.transfer(
          PAYMENT_WALLET,
          BigInt(expectedAmount),
        );
        const receipt = await tx.wait();

        if (!receipt || receipt.status !== 1) {
          res.status(500).json({
            success: false,
            message: "USDT transfer failed on-chain",
            data: { txHash: tx.hash },
          });
          return;
        }

        txHash = tx.hash;
        amountFormatted = `${(expectedAmount / 1e6).toFixed(2)} USDT`;
        tokenSymbol = "USDT";

        console.log(`[Crypto Pay] USDT sent: txHash=${txHash}`);
      }

      // Activate subscription (same logic as /crypto/verify)
      const tier = planId === "pro_plus" ? "pro_plus" : "pro";
      const limits = SUBSCRIPTION_LIMITS[tier as SubscriptionTier];

      user.subscription = {
        ...user.subscription,
        tier: tier as SubscriptionTier,
        status: "active",
        paymentProvider: "crypto",
        lastCryptoPaymentTx: txHash,
        walletAddress: walletAddress,
        startDate: new Date(),
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        callUsage: {
          used: user.subscription?.callUsage?.used || 0,
          limit: limits.callsPerMonth,
          bonusCalls: user.subscription?.callUsage?.bonusCalls || 0,
          resetDate: getNextMonthReset(),
        },
      };

      // Record transaction
      await Transaction.create({
        userId: user._id,
        walletAddress: walletAddress.toLowerCase(),
        type: "subscription_payment",
        status: "confirmed",
        txHash: txHash,
        chain: walletChain,
        chainId: chainConfig.chainId,
        amountFormatted,
        tokenSymbol,
        description: `Subscription payment (${tier}): ${amountFormatted}`,
        confirmedAt: new Date(),
      });

      // Mint MOMAI tokens
      let tokensMinted: number | undefined;
      let tokensTxHash: string | undefined;

      if (isTokenConfigured(walletChain)) {
        const tokenAmount = TOKENS_PER_TIER[tier] || 30;
        console.log(
          `[Crypto Pay] Minting ${tokenAmount} MOMAI tokens to ${walletAddress}`,
        );

        const tokenResult = await mintTokens(walletAddress, tokenAmount);
        if (tokenResult.success) {
          tokensMinted = tokenAmount;
          tokensTxHash = tokenResult.txHash;
          console.log(
            `[Crypto Pay] MOMAI tokens minted: ${tokenAmount}, txHash: ${tokenResult.txHash}`,
          );

          await Transaction.create({
            userId: user._id,
            walletAddress: walletAddress.toLowerCase(),
            type: "token_mint",
            status: "confirmed",
            txHash: tokenResult.txHash,
            chain: walletChain,
            chainId: chainConfig.chainId,
            tokenAmount: tokenAmount,
            tokenSymbol: "MOMAI",
            description: `Subscription (${tier}): Received ${tokenAmount} MOMAI tokens`,
            confirmedAt: new Date(),
          });
        } else {
          console.error(
            `[Crypto Pay] Failed to mint tokens: ${tokenResult.error}`,
          );
        }
      }

      await user.save();

      console.log(
        `[Crypto Pay] Subscription activated: tier=${tier}, txHash=${txHash}`,
      );

      res.json({
        success: true,
        message: "Payment successful! Subscription activated.",
        data: {
          txHash,
          tier,
          tokenType,
          amountFormatted,
          subscription: {
            tier: user.subscription.tier,
            currentPeriodEnd: user.subscription.currentPeriodEnd,
          },
          tokensMinted,
          tokensTxHash,
        },
      });
    } catch (error: any) {
      console.error("[Crypto Pay] Error:", error);

      // Check for common errors
      const errorMsg = error?.message || "Payment failed";
      if (
        errorMsg.includes("insufficient funds") ||
        errorMsg.includes("INSUFFICIENT_FUNDS")
      ) {
        res.status(400).json({
          success: false,
          message: "Insufficient funds in wallet",
        });
        return;
      }

      res.status(500).json({
        success: false,
        message: "Payment failed. Please try again.",
        error: errorMsg,
      });
    }
  },
);

// ==================== CALL USAGE ====================

// Use a call (called internally when making AI calls)
router.post("/use-call", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user!._id);

    if (!user) {
      res.status(404).json({ success: false, message: "User not found" });
      return;
    }

    // Check if user is on free tier with BYOK
    if (user.subscription.tier === "free") {
      if (user.aiSettings?.apiKey) {
        // BYOK user - unlimited calls
        res.json({ success: true, message: "BYOK - no limit", remaining: -1 });
        return;
      } else {
        res.status(403).json({
          success: false,
          message: "Please subscribe or add your own API key",
        });
        return;
      }
    }

    // Check if reset is needed
    const now = new Date();
    if (now >= user.subscription.callUsage.resetDate) {
      user.subscription.callUsage.used = 0;
      user.subscription.callUsage.resetDate = getNextMonthReset();
    }

    // Check available calls
    const totalAvailable =
      user.subscription.callUsage.limit +
      user.subscription.callUsage.bonusCalls;
    const remaining = totalAvailable - user.subscription.callUsage.used;

    if (remaining <= 0) {
      res.status(403).json({
        success: false,
        message: "No calls remaining. Please purchase a call pack.",
        remaining: 0,
      });
      return;
    }

    // Decrement calls - use bonus first, then monthly
    user.subscription.callUsage.used += 1;
    await user.save();

    res.json({
      success: true,
      message: "Call used",
      remaining: remaining - 1,
    });
  } catch (error) {
    console.error("Use call error:", error);
    res.status(500).json({ success: false, message: "Error using call" });
  }
});

// Check if user can make a call
router.get("/can-call", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user!._id).select(
      "+aiSettings.apiKey",
    );

    if (!user) {
      res.status(404).json({ success: false, message: "User not found" });
      return;
    }

    // BYOK users can always call
    if (user.subscription.tier === "free" && user.aiSettings?.apiKey) {
      res.json({
        success: true,
        data: {
          canCall: true,
          reason: "byok",
          callsRemaining: -1,
        },
      });
      return;
    }

    // Free users without BYOK - check for free trial
    if (user.subscription.tier === "free") {
      // Allow 1 free trial call
      if (!user.freeTrialUsed) {
        res.json({
          success: true,
          data: {
            canCall: true,
            reason: "free_trial",
            callsRemaining: 1,
            isFreeTrial: true,
          },
        });
        return;
      }

      res.json({
        success: true,
        data: {
          canCall: false,
          reason: "trial_used",
          callsRemaining: 0,
        },
      });
      return;
    }

    // Check remaining calls for paid users
    const totalAvailable =
      user.subscription.callUsage.limit +
      user.subscription.callUsage.bonusCalls;
    const remaining = totalAvailable - user.subscription.callUsage.used;

    res.json({
      success: true,
      data: {
        canCall: remaining > 0,
        reason: remaining > 0 ? "has_calls" : "no_calls_remaining",
        callsRemaining: remaining,
      },
    });
  } catch (error) {
    console.error("Can call check error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error checking call availability" });
  }
});

// ==================== NFT SEASON PASS ====================

// Check NFT Season Pass status for a wallet
router.get(
  "/nft/status",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      const walletAddress = user.subscription?.walletAddress;

      if (!walletAddress) {
        res.json({
          success: true,
          data: {
            hasWallet: false,
            hasValidPass: false,
            pass: null,
          },
        });
        return;
      }

      // Check on-chain NFT status
      const passInfo = await getSeasonPassForWallet(walletAddress);

      res.json({
        success: true,
        data: {
          hasWallet: true,
          hasValidPass: passInfo?.isValid || false,
          pass: passInfo
            ? {
                tokenId: passInfo.tokenId,
                tier: passInfo.tierName,
                callsPerMonth: passInfo.callsPerMonth,
                startDate: passInfo.startDate,
                expiresAt: passInfo.expiresAt,
                daysRemaining: passInfo.daysRemaining,
                purchaseChain: passInfo.purchaseChain,
                nftChain: passInfo.chain,
                isValid: passInfo.isValid,
              }
            : null,
          // Also include backend subscription data
          backendSubscription: {
            tier: user.subscription.tier,
            nftTokenId: user.subscription.nftTokenId,
            nftChain: user.subscription.nftChain,
          },
        },
      });
    } catch (error) {
      console.error("NFT status check error:", error);
      res
        .status(500)
        .json({ success: false, message: "Error checking NFT status" });
    }
  },
);

// Verify subscription via NFT (alternative to backend check)
router.post(
  "/nft/verify",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      const walletAddress = user.subscription?.walletAddress;

      if (!walletAddress) {
        res.status(400).json({
          success: false,
          message: "No wallet linked to account",
        });
        return;
      }

      // Check on-chain NFT
      const passInfo = await getSeasonPassForWallet(walletAddress);

      if (!passInfo || !passInfo.isValid) {
        res.json({
          success: true,
          data: {
            verified: false,
            reason: passInfo ? "pass_expired" : "no_pass_found",
          },
        });
        return;
      }

      // Update backend subscription to match NFT
      const tier = passInfo.tierName as SubscriptionTier;
      const limits = SUBSCRIPTION_LIMITS[tier];

      user.subscription.tier = tier;
      user.subscription.status = "active";
      user.subscription.currentPeriodEnd = passInfo.expiresAt;
      user.subscription.callUsage.limit = limits.callsPerMonth;
      user.subscription.nftTokenId = passInfo.tokenId;

      await user.save();

      res.json({
        success: true,
        data: {
          verified: true,
          tier: passInfo.tierName,
          callsPerMonth: passInfo.callsPerMonth,
          daysRemaining: passInfo.daysRemaining,
          expiresAt: passInfo.expiresAt,
        },
      });
    } catch (error) {
      console.error("NFT verify error:", error);
      res.status(500).json({ success: false, message: "Error verifying NFT" });
    }
  },
);

// Mint NFT Season Pass on behalf of user (for email users with backend-managed wallets)
// The backend signs and sends the transaction using the user's encrypted private key
// Supports both AVAX (publicMint) and USDT (approve + publicMintWithUSDT) payment
router.post(
  "/nft/mint",
  [
    body("tier")
      .isInt({ min: 1, max: 2 })
      .withMessage("Tier must be 1 (Pro) or 2 (Pro+)"),
    body("durationMonths")
      .isInt({ min: 1, max: 12 })
      .withMessage("Duration must be 1-12 months"),
    body("chain").notEmpty().withMessage("Chain is required"),
    body("tokenType")
      .optional()
      .isIn(["native", "usdt"])
      .withMessage("Token type must be native or usdt"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { tier, durationMonths, chain, tokenType = "native" } = req.body;
      // Select encrypted private key for signing transaction
      const user = await User.findById(req.user!._id).select(
        "+generatedWallet.encryptedPrivateKey",
      );

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Check if user has a backend-generated wallet with private key
      if (!user.generatedWallet?.encryptedPrivateKey) {
        res.status(400).json({
          success: false,
          message:
            "No backend-managed wallet found. Please use app wallet to mint.",
        });
        return;
      }

      const walletAddress = user.generatedWallet.address;

      console.log(
        `[NFT Mint] Starting mint for ${walletAddress}: tier=${tier}, duration=${durationMonths}, chain=${chain}`,
      );

      // Import required modules
      const { ethers } = await import("ethers");
      const { decryptPrivateKey } = await import("../utils/wallet");
      const { mintTokens, TOKENS_PER_TIER } =
        await import("../services/momaiToken");

      // Decrypt the private key
      const privateKey = decryptPrivateKey(
        user.generatedWallet.encryptedPrivateKey,
      );

      // Get chain configuration
      const chainConfigs: Record<
        string,
        { rpcUrl: string; chainId: number; contractAddress: string }
      > = {
        avalanchefuji: {
          rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
          chainId: 43113,
          contractAddress:
            process.env.NFT_CONTRACT_ADDRESS_AVALANCHE_FUJI ||
            "0x88a5036f9DCd85bcAC8564CB2Ef4781F8Bb14595",
        },
        avalanche: {
          rpcUrl:
            process.env.AVALANCHE_RPC_URL ||
            "https://api.avax.network/ext/bc/C/rpc",
          chainId: 43114,
          contractAddress: process.env.NFT_CONTRACT_ADDRESS_AVALANCHE || "",
        },
      };

      const chainConfig = chainConfigs[chain.toLowerCase().replace(/\s+/g, "")];
      if (!chainConfig) {
        res.status(400).json({
          success: false,
          message: `Unsupported chain: ${chain}. Use avalancheFuji or avalanche.`,
        });
        return;
      }

      // Create provider and wallet
      const provider = new ethers.JsonRpcProvider(chainConfig.rpcUrl);
      const wallet = new ethers.Wallet(privateKey, provider);

      // Verify wallet address matches
      if (wallet.address.toLowerCase() !== walletAddress.toLowerCase()) {
        console.error(
          `[NFT Mint] Wallet address mismatch: ${wallet.address} vs ${walletAddress}`,
        );
        res
          .status(500)
          .json({ success: false, message: "Wallet address mismatch" });
        return;
      }

      // USDT addresses per chain
      const usdtAddresses: Record<string, string> = {
        avalanchefuji: "0xb64808c1Aaf5374794aE91C7C6331f48367fec32", // MockUSDT (USDT.BMW)
        avalanche: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7",
      };

      // Create NFT contract instance
      const contractABI = [
        "function publicMint(uint8 tier, uint8 durationMonths) external payable returns (uint256)",
        "function publicMintWithUSDT(uint8 tier, uint8 durationMonths) external returns (uint256)",
        "function getPrice(uint8 tier, uint8 durationMonths) external view returns (uint256)",
        "function getUSDPrice(uint8 tier, uint8 durationMonths) public view returns (uint256)",
        "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
      ];
      const contract = new ethers.Contract(
        chainConfig.contractAddress,
        contractABI,
        wallet,
      );

      const erc20ABI = [
        "function approve(address spender, uint256 amount) external returns (bool)",
        "function allowance(address owner, address spender) external view returns (uint256)",
        "function balanceOf(address account) external view returns (uint256)",
      ];

      let tx;
      let amountFormatted: string;
      let tokenSymbol: string;

      if (tokenType === "usdt") {
        // ---- USDT Payment Path ----
        const usdtAddr = usdtAddresses[chain.toLowerCase().replace(/\s+/g, "")];
        if (!usdtAddr) {
          res.status(400).json({ success: false, message: "USDT not available on this chain" });
          return;
        }

        const usdtContract = new ethers.Contract(usdtAddr, erc20ABI, wallet);

        // Get price from contract (6 decimals)
        const usdtPrice: bigint = await contract.getUSDPrice(tier, durationMonths);
        console.log(`[NFT Mint] USDT price: ${ethers.formatUnits(usdtPrice, 6)} USDT`);

        // Check USDT balance
        const usdtBalance: bigint = await usdtContract.balanceOf(wallet.address);
        if (usdtBalance < usdtPrice) {
          res.status(400).json({
            success: false,
            message: `Insufficient USDT balance. Need ${ethers.formatUnits(usdtPrice, 6)}, have ${ethers.formatUnits(usdtBalance, 6)}`,
          });
          return;
        }

        // Check gas for approve + mint
        const gasBalance = await provider.getBalance(wallet.address);
        const gasBuffer = ethers.parseEther("0.002");
        if (gasBalance < gasBuffer) {
          res.status(400).json({
            success: false,
            message: `Insufficient AVAX for gas. Need ~0.002, have ${ethers.formatEther(gasBalance)}`,
          });
          return;
        }

        // Check allowance and approve if needed
        const currentAllowance: bigint = await usdtContract.allowance(wallet.address, chainConfig.contractAddress);
        if (currentAllowance < usdtPrice) {
          console.log(`[NFT Mint] Approving USDT: ${ethers.formatUnits(usdtPrice, 6)}`);
          const approveTx = await usdtContract.approve(chainConfig.contractAddress, usdtPrice);
          await approveTx.wait();
          console.log(`[NFT Mint] USDT approved: ${approveTx.hash}`);
        }

        // Call publicMintWithUSDT
        const gasEstimate = await contract.publicMintWithUSDT.estimateGas(tier, durationMonths);
        const gasLimit = (gasEstimate * 130n) / 100n;
        tx = await contract.publicMintWithUSDT(tier, durationMonths, { gasLimit });
        amountFormatted = `${ethers.formatUnits(usdtPrice, 6)} USDT`;
        tokenSymbol = "USDT";
      } else {
        // ---- AVAX Payment Path ----
        const balance = await provider.getBalance(wallet.address);
        console.log(`[NFT Mint] Wallet balance: ${ethers.formatEther(balance)} AVAX`);

        // Get price from contract (uses Chainlink oracle)
        let totalPrice: bigint;
        try {
          totalPrice = await contract.getPrice(tier, durationMonths);
        } catch {
          // Fallback to hardcoded prices if contract call fails
          const monthlyPrice = tier === 1 ? ethers.parseEther("0.003") : ethers.parseEther("0.006");
          totalPrice = monthlyPrice * BigInt(durationMonths);
          if (durationMonths === 3) totalPrice = (totalPrice * 90n) / 100n;
          else if (durationMonths >= 12) totalPrice = (totalPrice * 75n) / 100n;
        }

        console.log(`[NFT Mint] AVAX price: ${ethers.formatEther(totalPrice)} AVAX`);

        const gasBuffer = ethers.parseEther("0.001");
        if (balance < totalPrice + gasBuffer) {
          res.status(400).json({
            success: false,
            message: `Insufficient balance. Need ${ethers.formatEther(totalPrice + gasBuffer)} AVAX, have ${ethers.formatEther(balance)} AVAX`,
          });
          return;
        }

        const gasEstimate = await contract.publicMint.estimateGas(tier, durationMonths, { value: totalPrice });
        const gasLimit = (gasEstimate * 130n) / 100n;
        tx = await contract.publicMint(tier, durationMonths, { value: totalPrice, gasLimit });
        amountFormatted = `${ethers.formatEther(totalPrice)} AVAX`;
        tokenSymbol = "AVAX";
      }

      console.log(`[NFT Mint] Transaction sent: ${tx.hash}`);

      // Wait for confirmation
      const receipt = await tx.wait();

      if (!receipt || receipt.status !== 1) {
        console.error(`[NFT Mint] Transaction failed: ${tx.hash}`);
        res.status(500).json({
          success: false,
          message: "Transaction failed",
          data: { txHash: tx.hash },
        });
        return;
      }

      // Parse tokenId from Transfer event
      let tokenId: string | undefined;
      for (const log of receipt.logs) {
        try {
          const parsed = contract.interface.parseLog({
            topics: log.topics as string[],
            data: log.data,
          });
          if (parsed?.name === "Transfer") {
            tokenId = parsed.args[2].toString();
            break;
          }
        } catch {
          // Not our event
        }
      }

      console.log(
        `[NFT Mint] NFT minted! tokenId=${tokenId}, txHash=${tx.hash}`,
      );

      // Record NFT mint transaction
      await Transaction.create({
        userId: user._id,
        walletAddress: walletAddress.toLowerCase(),
        type: "nft_mint",
        status: "confirmed",
        txHash: tx.hash,
        chain: chain,
        chainId: chainConfig.chainId,
        amount: "0",
        amountFormatted,
        tokenSymbol,
        nftTokenId: tokenId,
        nftTier: tier === 1 ? "pro" : "pro_plus",
        nftDurationMonths: durationMonths,
        description: `Minted NFT Season Pass (${tier === 1 ? "Pro" : "Pro+"}, ${durationMonths} month${durationMonths > 1 ? "s" : ""})`,
        gasUsed: receipt.gasUsed?.toString(),
        gasPrice: receipt.gasPrice?.toString(),
        confirmedAt: new Date(),
      });

      // Update user subscription
      const tierName = tier === 1 ? "pro" : "pro_plus";
      const limits = SUBSCRIPTION_LIMITS[tierName as SubscriptionTier];
      const expiresAt = new Date(
        Date.now() + durationMonths * 30 * 24 * 60 * 60 * 1000,
      );

      user.subscription = {
        ...user.subscription,
        tier: tierName as SubscriptionTier,
        status: "active",
        paymentProvider: "crypto",
        walletAddress: walletAddress,
        startDate: new Date(),
        currentPeriodStart: new Date(),
        currentPeriodEnd: expiresAt,
        callUsage: {
          used: user.subscription?.callUsage?.used || 0,
          limit: limits.callsPerMonth,
          bonusCalls: user.subscription?.callUsage?.bonusCalls || 0,
          resetDate: new Date(
            new Date().getFullYear(),
            new Date().getMonth() + 1,
            1,
          ),
        },
        nftTokenId: tokenId,
        nftMintTx: tx.hash,
        nftChain: chain,
      };

      // Mint MOMAI tokens
      let tokensMinted: number | undefined;
      let tokensTxHash: string | undefined;

      if (isTokenConfigured()) {
        const tokenAmount = TOKENS_PER_TIER[tierName] || 30;
        console.log(
          `[NFT Mint] Minting ${tokenAmount} MOMAI tokens to ${walletAddress}`,
        );

        const tokenResult = await mintTokens(walletAddress, tokenAmount);
        if (tokenResult.success) {
          tokensMinted = tokenAmount;
          tokensTxHash = tokenResult.txHash;
          console.log(
            `[NFT Mint] MOMAI tokens minted: ${tokenAmount}, txHash: ${tokenResult.txHash}`,
          );

          // Record token mint transaction
          await Transaction.create({
            userId: user._id,
            walletAddress: walletAddress.toLowerCase(),
            type: "token_mint",
            status: "confirmed",
            txHash: tokenResult.txHash,
            chain: "avalancheFuji", // Token contract is on Arbitrum Sepolia
            chainId: 43113,
            tokenAmount: tokenAmount,
            tokenSymbol: "MOMAI",
            description: `Minted ${tokenAmount} MOMAI tokens (${tierName} Season Pass bonus)`,
            confirmedAt: new Date(),
          });
        } else {
          console.error(
            `[NFT Mint] Failed to mint MOMAI tokens: ${tokenResult.error}`,
          );
        }
      }

      await user.save();

      res.json({
        success: true,
        message: "NFT Season Pass minted successfully",
        data: {
          txHash: tx.hash,
          tokenId,
          tier: tierName,
          durationMonths,
          expiresAt,
          tokensMinted,
          tokensTxHash,
        },
      });
    } catch (error) {
      console.error("[NFT Mint] Error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to mint NFT",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// Verify on-chain NFT purchase and mint MOMAI tokens
// Called by the app after user mints NFT via publicMint on the contract
router.post(
  "/nft/verify-purchase",
  [
    body("txHash").notEmpty().withMessage("Transaction hash is required"),
    body("chain").notEmpty().withMessage("Chain is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { txHash, chain, walletAddress: bodyWallet } = req.body;
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Use wallet from request body (external wallet), or fall back to stored wallets
      const walletAddress =
        bodyWallet ||
        user.subscription?.walletAddress ||
        user.walletAddress ||
        user.generatedWallet?.address;

      // Save external wallet to user record if provided and not already stored
      if (bodyWallet && /^0x[a-fA-F0-9]{40}$/.test(bodyWallet) && !user.walletAddress) {
        user.walletAddress = bodyWallet;
        console.log(`[NFT Verify] Saved external wallet ${bodyWallet} to user ${user.email}`);
      }

      if (!walletAddress) {
        res.status(400).json({
          success: false,
          message: "No wallet linked to account",
        });
        return;
      }

      // Check if this transaction was already processed
      if (user.subscription?.nftMintTx === txHash) {
        res.status(400).json({
          success: false,
          message: "This transaction has already been processed",
        });
        return;
      }

      console.log(
        `[NFT Verify] Checking on-chain NFT for ${walletAddress} after tx ${txHash} on ${chain}`,
      );

      // Wait a moment for the transaction to be indexed (if just minted)
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // Check on-chain NFT status
      const passInfo = await getSeasonPassForWallet(walletAddress);

      if (!passInfo || !passInfo.isValid) {
        console.log(
          `[NFT Verify] No valid pass found for ${walletAddress}`,
          passInfo,
        );
        res.status(400).json({
          success: false,
          message: "No valid NFT Season Pass found on-chain",
          data: { passInfo },
        });
        return;
      }

      console.log(
        `[NFT Verify] Found valid pass: tokenId=${passInfo.tokenId}, tier=${passInfo.tierName}`,
      );

      // Update backend subscription to match NFT
      const tier = passInfo.tierName as SubscriptionTier;
      const limits = SUBSCRIPTION_LIMITS[tier];

      user.subscription.tier = tier;
      user.subscription.status = "active";
      user.subscription.paymentProvider = "crypto";
      user.subscription.walletAddress = walletAddress;
      user.subscription.currentPeriodStart = passInfo.startDate;
      user.subscription.currentPeriodEnd = passInfo.expiresAt;
      user.subscription.callUsage.limit = limits.callsPerMonth;
      user.subscription.nftTokenId = passInfo.tokenId;
      user.subscription.nftMintTx = txHash;
      user.subscription.nftChain = passInfo.chain;

      // Mint MOMAI tokens to the user
      let tokensMinted: number | undefined;
      let tokensTxHash: string | undefined;

      if (isTokenConfigured()) {
        const { mintTokens, TOKENS_PER_TIER } =
          await import("../services/momaiToken");
        const tokenAmount = TOKENS_PER_TIER[tier] || 30;

        console.log(
          `[NFT Verify] Minting ${tokenAmount} MOMAI tokens to ${walletAddress}`,
        );

        const tokenResult = await mintTokens(walletAddress, tokenAmount);
        if (tokenResult.success) {
          tokensMinted = tokenAmount;
          tokensTxHash = tokenResult.txHash;
          console.log(
            `[NFT Verify] MOMAI tokens minted: ${tokenAmount}, txHash: ${tokenResult.txHash}`,
          );
        } else {
          console.error(
            `[NFT Verify] Failed to mint MOMAI tokens: ${tokenResult.error}`,
          );
        }
      }

      await user.save();

      res.json({
        success: true,
        message: "NFT purchase verified and tokens minted",
        data: {
          verified: true,
          tier: passInfo.tierName,
          callsPerMonth: passInfo.callsPerMonth,
          daysRemaining: passInfo.daysRemaining,
          expiresAt: passInfo.expiresAt,
          tokenId: passInfo.tokenId,
          tokensMinted,
          tokensTxHash,
        },
      });
    } catch (error) {
      console.error("NFT purchase verify error:", error);
      res.status(500).json({
        success: false,
        message: "Error verifying NFT purchase",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// ==================== TRANSACTION HISTORY ====================

// Get user's transaction history
router.get(
  "/transactions",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      // Pagination
      const page = parseInt(req.query.page as string) || 1;
      const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
      const skip = (page - 1) * limit;

      // Optional filters
      const typeFilter = req.query.type as string;
      const statusFilter = req.query.status as string;

      const query: Record<string, any> = { userId: user._id };
      if (typeFilter) query.type = typeFilter;
      if (statusFilter) query.status = statusFilter;

      const [transactions, total] = await Promise.all([
        Transaction.find(query)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Transaction.countDocuments(query),
      ]);

      res.json({
        success: true,
        data: {
          transactions,
          pagination: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
            hasMore: skip + transactions.length < total,
          },
        },
      });
    } catch (error) {
      console.error("Get transactions error:", error);
      res
        .status(500)
        .json({ success: false, message: "Error fetching transactions" });
    }
  },
);

// Get transaction summary/stats
router.get(
  "/transactions/summary",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = await User.findById(req.user!._id);

      if (!user) {
        res.status(404).json({ success: false, message: "User not found" });
        return;
      }

      const summary = await Transaction.aggregate([
        { $match: { userId: user._id } },
        {
          $group: {
            _id: "$type",
            count: { $sum: 1 },
            totalTokens: {
              $sum: {
                $cond: [
                  { $in: ["$type", ["token_mint", "token_receive"]] },
                  "$tokenAmount",
                  0,
                ],
              },
            },
            spentTokens: {
              $sum: {
                $cond: [{ $eq: ["$type", "token_spend"] }, "$tokenAmount", 0],
              },
            },
          },
        },
      ]);

      // Get recent transactions
      const recentTransactions = await Transaction.find({ userId: user._id })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean();

      // Calculate totals
      const totals = {
        nftMints: 0,
        tokensMinted: 0,
        tokensSpent: 0,
        totalTransactions: 0,
      };

      summary.forEach((s) => {
        totals.totalTransactions += s.count;
        if (s._id === "nft_mint") totals.nftMints = s.count;
        if (s._id === "token_mint" || s._id === "token_receive") {
          totals.tokensMinted += s.totalTokens;
        }
        if (s._id === "token_spend") totals.tokensSpent += s.spentTokens;
      });

      res.json({
        success: true,
        data: {
          summary: totals,
          byType: summary,
          recentTransactions,
        },
      });
    } catch (error) {
      console.error("Get transaction summary error:", error);
      res
        .status(500)
        .json({ success: false, message: "Error fetching summary" });
    }
  },
);

// Helper functions
function getNextMonthReset(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
}

function getDefaultTokenSymbol(network: string): string {
  return "AVAX";
}

export default router;

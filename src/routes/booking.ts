import express, { Request, Response } from "express";
import { body, param } from "express-validator";
import AppointmentRequest from "../models/AppointmentRequest";
import Provider from "../models/Provider";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";
import * as twilioService from "../services/twilio";
import * as retellService from "../services/retell";
import User, { IUser } from "../models/User";
import { IProvider } from "../models/Provider";
import { IAppointmentRequest } from "../models/AppointmentRequest";
import {
  getScheduledCallTime,
  formatScheduledTime,
} from "../utils/businessHours";
import { getUserWalletAddress, getUserWalletChain } from "../utils/wallet";
import {
  getTokenBalance,
  isTokenConfigured,
  hasTokens,
  escrowTokenForBooking,
  deductToken,
  isEscrowConfigured,
  getEscrowContractAddress,
  getTokenContractAddress,
  getRpcUrl,
  getChainId,
  getEscrowBackendWalletAddress,
} from "../services/momaiToken";
import { ethers } from "ethers";
import Transaction from "../models/Transaction";
import { sendBookingInProgressNotification } from "../services/notification";

const router = express.Router();

router.use(authenticate);

// Token ABI for checking allowance
const TOKEN_ABI = [
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
];

// Check if user can book (has tokens and has approved escrow contract)
router.get("/pre-check", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user!;
    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);

    console.log(`[Booking Pre-Check] ========== START ==========`);
    console.log(`[Booking Pre-Check] User ID: ${user._id}`);
    console.log(`[Booking Pre-Check] User email: ${user.email}`);
    console.log(`[Booking Pre-Check] Wallet address: ${walletAddress}`);
    console.log(`[Booking Pre-Check] Wallet chain: ${walletChain}`);
    console.log(
      `[Booking Pre-Check] User walletAddress field: ${user.walletAddress}`,
    );
    console.log(
      `[Booking Pre-Check] User generatedWallet: ${JSON.stringify(user.generatedWallet ? { address: user.generatedWallet.address, chain: user.generatedWallet.chain } : null)}`,
    );

    if (!walletAddress) {
      console.log(`[Booking Pre-Check] ERROR: No wallet found`);
      res.status(400).json({
        success: false,
        canBook: false,
        message: "No wallet found. Please generate a wallet first.",
        code: "NO_WALLET",
      });
      return;
    }

    // Check if token system is configured
    const tokenConfigured = isTokenConfigured(walletChain);
    console.log(
      `[Booking Pre-Check] Token configured for chain ${walletChain}: ${tokenConfigured}`,
    );

    if (!tokenConfigured) {
      console.log(
        `[Booking Pre-Check] Token system not configured, allowing booking`,
      );
      res.json({
        success: true,
        canBook: true,
        message: "Token system not configured, booking allowed.",
      });
      return;
    }

    // Check token balance
    console.log(
      `[Booking Pre-Check] Fetching token balance for ${walletAddress} on ${walletChain}...`,
    );
    const balance = await getTokenBalance(walletAddress, walletChain);
    console.log(`[Booking Pre-Check] Token balance: ${balance}`);
    const userHasTokens = balance >= 1;
    console.log(
      `[Booking Pre-Check] Has enough tokens (>=1): ${userHasTokens}`,
    );

    if (!userHasTokens) {
      console.log(
        `[Booking Pre-Check] ERROR: Insufficient tokens (balance: ${balance})`,
      );
      res.status(402).json({
        success: false,
        canBook: false,
        message:
          "Insufficient MOMAI tokens. You need at least 1 token to book.",
        code: "INSUFFICIENT_TOKENS",
        data: {
          balance,
          required: 1,
          walletAddress,
          chain: walletChain,
        },
      });
      return;
    }

    // Check if escrow contract is configured
    const escrowConfigured = isEscrowConfigured();
    console.log(`[Booking Pre-Check] Escrow configured: ${escrowConfigured}`);

    if (!escrowConfigured) {
      console.log(
        `[Booking Pre-Check] Escrow not configured, allowing booking`,
      );
      res.json({
        success: true,
        canBook: true,
        message: "Escrow not configured, booking allowed with tokens.",
        data: { balance },
      });
      return;
    }

    // Check if user has approved escrow contract
    const escrowAddress = getEscrowContractAddress();
    const tokenAddress = getTokenContractAddress(walletChain);

    console.log(`[Booking Pre-Check] Escrow address: ${escrowAddress}`);
    console.log(`[Booking Pre-Check] Token address: ${tokenAddress}`);

    if (!escrowAddress || !tokenAddress) {
      console.log(
        `[Booking Pre-Check] Contract addresses missing, allowing booking`,
      );
      res.json({
        success: true,
        canBook: true,
        message: "Contract addresses not configured.",
        data: { balance },
      });
      return;
    }

    // Check allowance on-chain
    const rpcUrl = getRpcUrl(walletChain as any);
    console.log(`[Booking Pre-Check] RPC URL: ${rpcUrl}`);

    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const tokenContract = new ethers.Contract(
      tokenAddress,
      TOKEN_ABI,
      provider,
    );

    console.log(`[Booking Pre-Check] Checking on-chain allowance...`);
    const decimals = await tokenContract.decimals();
    console.log(`[Booking Pre-Check] Token decimals: ${decimals}`);
    const oneToken = BigInt(10) ** BigInt(decimals);
    console.log(`[Booking Pre-Check] One token in wei: ${oneToken.toString()}`);

    const allowance = await tokenContract.allowance(
      walletAddress,
      escrowAddress,
    );
    console.log(
      `[Booking Pre-Check] Current allowance: ${allowance.toString()}`,
    );

    const hasApproval = allowance >= oneToken;
    console.log(
      `[Booking Pre-Check] Has approval (allowance >= oneToken): ${hasApproval}`,
    );

    if (!hasApproval) {
      console.log(`[Booking Pre-Check] NEEDS APPROVAL - allowance too low`);
      console.log(
        `[Booking Pre-Check] ========== END (needs approval) ==========`,
      );
      res.json({
        success: true,
        canBook: false,
        needsApproval: true,
        message:
          "Please approve the escrow contract to spend your MOMAI tokens before booking.",
        code: "NEEDS_APPROVAL",
        data: {
          balance,
          walletAddress,
          chain: walletChain,
          escrowContractAddress: escrowAddress,
          tokenContractAddress: tokenAddress,
          currentAllowance: allowance.toString(),
          requiredAllowance: oneToken.toString(),
        },
      });
      return;
    }

    console.log(`[Booking Pre-Check] SUCCESS - ready to book`);
    console.log(`[Booking Pre-Check] ========== END (success) ==========`);
    res.json({
      success: true,
      canBook: true,
      message: "Ready to book.",
      data: {
        balance,
        walletAddress,
        chain: walletChain,
        hasApproval: true,
      },
    });
  } catch (error) {
    console.error("[Booking Pre-Check] ERROR:", error);
    console.log(`[Booking Pre-Check] ========== END (error) ==========`);
    res.status(500).json({
      success: false,
      canBook: false,
      message: "Error checking booking eligibility",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// Debug endpoint to get escrow system info (for funding the backend wallet)
router.get(
  "/debug/escrow-info",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const escrowBackendWallet = getEscrowBackendWalletAddress();
      const escrowContractAddress = getEscrowContractAddress();
      const escrowConfigured = isEscrowConfigured();

      // Get backend wallet balance if we have the address
      let backendWalletBalance = "0";
      if (escrowBackendWallet) {
        const rpcUrl = getRpcUrl("avalancheFuji");
        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const balance = await provider.getBalance(escrowBackendWallet);
        backendWalletBalance = ethers.formatEther(balance);
      }

      res.json({
        success: true,
        data: {
          escrowConfigured,
          escrowBackendWallet,
          escrowContractAddress,
          backendWalletBalance: `${backendWalletBalance} AVAX`,
          message: escrowBackendWallet
            ? `Send testnet AVAX to ${escrowBackendWallet} to fund the escrow backend wallet`
            : "Escrow backend wallet not configured",
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: "Error fetching escrow info",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// Approve escrow contract for users with generated wallets (email login)
// The backend signs the approval transaction using the user's generated wallet
router.post(
  "/approve-escrow",
  async (req: Request, res: Response): Promise<void> => {
    try {
      // Re-fetch user with encrypted private key (it has select: false by default)
      const User = (await import("../models/User")).default;
      const userWithPrivateKey = await User.findById(req.userId).select(
        "+generatedWallet.encryptedPrivateKey +generatedWallet.encryptedMnemonic",
      );

      if (!userWithPrivateKey) {
        res.status(401).json({
          success: false,
          message: "User not found",
          code: "USER_NOT_FOUND",
        });
        return;
      }

      const user = userWithPrivateKey;

      console.log(`[Escrow Approval] User ${user.email || user._id}:`);
      console.log(`  - authMethod: ${user.authMethod}`);
      console.log(`  - walletAddress: ${user.walletAddress}`);
      console.log(`  - generatedWallet exists: ${!!user.generatedWallet}`);
      console.log(
        `  - generatedWallet.address: ${user.generatedWallet?.address}`,
      );
      console.log(
        `  - has encryptedPrivateKey: ${!!user.generatedWallet?.encryptedPrivateKey}`,
      );

      // Check if user has a generated wallet (email login)
      if (!user.generatedWallet?.encryptedPrivateKey) {
        res.status(400).json({
          success: false,
          message:
            "This endpoint is for email accounts with generated wallets. Use your wallet app to approve.",
          code: "NO_GENERATED_WALLET",
        });
        return;
      }

      const walletAddress = getUserWalletAddress(user);
      const walletChain = getUserWalletChain(user);

      if (!walletAddress) {
        res.status(400).json({
          success: false,
          message: "No wallet found for user.",
          code: "NO_WALLET",
        });
        return;
      }

      if (!isEscrowConfigured()) {
        res.status(400).json({
          success: false,
          message: "Escrow contract not configured.",
          code: "ESCROW_NOT_CONFIGURED",
        });
        return;
      }

      const escrowAddress = getEscrowContractAddress();
      const tokenAddress = getTokenContractAddress(walletChain);

      if (!escrowAddress || !tokenAddress) {
        res.status(400).json({
          success: false,
          message: "Contract addresses not configured.",
          code: "CONTRACTS_NOT_CONFIGURED",
        });
        return;
      }

      // Import wallet utility to decrypt private key
      const { decryptPrivateKey } = await import("../utils/wallet");

      // Decrypt the user's private key
      const privateKey = decryptPrivateKey(
        user.generatedWallet.encryptedPrivateKey,
      );

      // Get RPC URL for chain
      const rpcUrl = getRpcUrl(walletChain as any);

      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const wallet = new ethers.Wallet(privateKey, provider);

      // ERC20 approve ABI
      const approveABI = [
        "function approve(address spender, uint256 amount) external returns (bool)",
        "function decimals() external view returns (uint8)",
      ];

      const tokenContract = new ethers.Contract(
        tokenAddress,
        approveABI,
        wallet,
      );

      // Get decimals and calculate approval amount (1000 tokens max)
      const decimals = await tokenContract.decimals();
      const approvalAmount = BigInt(1000) * BigInt(10) ** BigInt(decimals);

      console.log(
        `[Booking] Approving escrow contract ${escrowAddress} to spend ${approvalAmount} tokens for user ${walletAddress}`,
      );

      // Estimate gas
      const gasEstimate = await tokenContract.approve.estimateGas(
        escrowAddress,
        approvalAmount,
      );
      const gasLimit = (gasEstimate * 120n) / 100n;

      // Send approval transaction
      const tx = await tokenContract.approve(escrowAddress, approvalAmount, {
        gasLimit,
      });
      console.log(`[Booking] Approval transaction sent: ${tx.hash}`);

      // Wait for confirmation
      const receipt = await tx.wait();

      if (!receipt || receipt.status !== 1) {
        throw new Error("Approval transaction failed");
      }

      console.log(
        `[Booking] Escrow approval confirmed for user ${walletAddress}, txHash: ${tx.hash}`,
      );

      res.json({
        success: true,
        message: "Escrow contract approved successfully.",
        data: {
          txHash: tx.hash,
          walletAddress,
          escrowContractAddress: escrowAddress,
        },
      });
    } catch (error) {
      console.error("Approve escrow error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to approve escrow contract.",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

router.post(
  "/request",
  [
    body("providerPhone")
      .trim()
      .notEmpty()
      .withMessage("Provider phone is required"),
    body("requestDetails")
      .trim()
      .notEmpty()
      .withMessage("Request details are required"),
    body("contactMethod")
      .isIn(["call", "sms"])
      .withMessage("Contact method must be call or sms"),
    body("preferredDates").optional().isArray(),
    body("serviceType").optional().trim(),
    body("estimatedDuration").optional().isInt({ min: 15, max: 480 }),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const user = req.user!;

      console.log(`[Booking Request] ========== START ==========`);
      console.log(`[Booking Request] User ID: ${user._id}`);
      console.log(`[Booking Request] User email: ${user.email}`);

      // Check if user has a wallet and MOMAI tokens
      const walletAddress = getUserWalletAddress(user);
      const walletChain = getUserWalletChain(user);

      console.log(`[Booking Request] Wallet address: ${walletAddress}`);
      console.log(`[Booking Request] Wallet chain: ${walletChain}`);

      if (!walletAddress) {
        console.log(`[Booking Request] ERROR: No wallet found`);
        res.status(400).json({
          success: false,
          message: "No wallet found. Please generate a wallet first.",
          code: "NO_WALLET",
        });
        return;
      }

      // Check token balance if token system is configured
      const tokenConfigured = isTokenConfigured(walletChain);
      console.log(`[Booking Request] Token configured: ${tokenConfigured}`);

      if (tokenConfigured) {
        console.log(`[Booking Request] Checking if user has tokens...`);
        const userHasTokens = await hasTokens(walletAddress, walletChain);
        console.log(`[Booking Request] User has tokens: ${userHasTokens}`);

        if (!userHasTokens) {
          const balance = await getTokenBalance(walletAddress, walletChain);
          console.log(
            `[Booking Request] ERROR: Insufficient tokens (balance: ${balance})`,
          );
          res.status(402).json({
            success: false,
            message:
              "Insufficient MOMAI tokens. You need at least 1 token to make a booking request.",
            code: "INSUFFICIENT_TOKENS",
            data: {
              balance,
              required: 1,
              walletAddress,
              chain: walletChain,
            },
          });
          return;
        }
      }

      const {
        provider: providerId,
        providerName,
        providerPhone,
        requestDetails,
        preferredDates,
        serviceType,
        estimatedDuration,
        contactMethod,
        scheduledFor,
        businessHours,
        isMomMe,
      } = req.body;

      let provider: IProvider | null = null;
      if (providerId) {
        provider = await Provider.findOne({
          _id: providerId,
          user: req.userId,
        });

        if (!provider) {
          res.status(404).json({
            success: false,
            message: "Provider not found",
          });
          return;
        }
      }

      // Determine when to schedule the call based on business hours
      let finalScheduledFor: Date | null = null;
      let scheduledMessage = "";

      if (
        businessHours?.weekdayText ||
        businessHours?.isOpenNow !== undefined
      ) {
        // Check business hours to determine when to call
        finalScheduledFor = getScheduledCallTime(
          businessHours.weekdayText,
          businessHours.isOpenNow,
        );

        if (finalScheduledFor) {
          scheduledMessage = `Call scheduled for ${formatScheduledTime(finalScheduledFor)} when the business is open`;
        }
      } else if (scheduledFor) {
        finalScheduledFor = new Date(scheduledFor);
      }

      const bookingRequest = new AppointmentRequest({
        user: req.userId,
        provider: providerId,
        providerName: providerName || provider?.name,
        providerPhone: providerPhone || provider?.phone,
        requestDetails,
        preferredDates,
        serviceType,
        estimatedDuration,
        contactMethod,
        scheduledFor: finalScheduledFor || undefined,
        businessHours: businessHours
          ? {
              weekdayText: businessHours.weekdayText,
              isOpenNow: businessHours.isOpenNow,
              nextOpenTime: finalScheduledFor,
            }
          : undefined,
        isMomMe: isMomMe || false,
      });

      await bookingRequest.save();

      // Escrow 1 MOMAI token upfront (will be refunded if booking fails)
      if (isTokenConfigured(walletChain) && walletAddress) {
        console.log(
          `[Booking] Escrowing token for booking ${bookingRequest._id} from ${walletAddress}`,
        );
        let escrowResult = await escrowTokenForBooking(
          walletAddress,
          bookingRequest._id.toString(),
          walletChain,
        );

        // If escrow failed due to missing approval, try to auto-approve for email users
        const needsApprovalCheck =
          (escrowResult as any).needsApproval ||
          escrowResult.code === "NEEDS_APPROVAL";
        if (!escrowResult.success && needsApprovalCheck) {
          console.log(
            `[Booking] Escrow failed due to missing approval, attempting auto-approve...`,
          );

          // Re-fetch user with encrypted private key
          const userWithKey = await User.findById(req.userId).select(
            "+generatedWallet.encryptedPrivateKey",
          );

          if (userWithKey?.generatedWallet?.encryptedPrivateKey) {
            // Import auto-approve function
            const { autoApproveEscrowForEmailUser } =
              await import("../services/momaiToken");

            console.log(
              `[Booking] User has generated wallet, auto-approving...`,
            );
            const approveResult = await autoApproveEscrowForEmailUser(
              walletAddress,
              userWithKey.generatedWallet.encryptedPrivateKey,
              walletChain,
            );

            if (approveResult.success) {
              console.log(
                `[Booking] Auto-approve successful: ${approveResult.txHash}`,
              );

              // Wait a moment for RPC to sync
              await new Promise((resolve) => setTimeout(resolve, 2000));

              // Retry escrow
              console.log(`[Booking] Retrying escrow after auto-approve...`);
              escrowResult = await escrowTokenForBooking(
                walletAddress,
                bookingRequest._id.toString(),
                walletChain,
              );
            } else {
              console.log(
                `[Booking] Auto-approve failed: ${approveResult.error}, falling back to deductToken...`,
              );
              // Auto-approve failed (e.g. user wallet has no gas) — fall back to deductToken
              const deductResult = await deductToken(
                walletAddress,
                "call",
                walletChain,
              );
              if (deductResult.success) {
                console.log(
                  `[Booking] deductToken succeeded after auto-approve failure: ${deductResult.txHash}`,
                );
                escrowResult = deductResult;
              } else {
                console.log(
                  `[Booking] deductToken also failed: ${deductResult.error}`,
                );
              }
            }
          } else {
            // External wallet (no private key) — fall back to deductToken
            // deductToken uses _transfer (no approval needed, owner/backend calls it directly)
            console.log(
              `[Booking] External wallet, no private key — falling back to deductToken...`,
            );
            const deductResult = await deductToken(
              walletAddress,
              "call",
              walletChain,
            );
            if (deductResult.success) {
              console.log(
                `[Booking] deductToken succeeded: ${deductResult.txHash}`,
              );
              // Treat as a successful token charge (not escrow, but token spent)
              escrowResult = deductResult;
            } else {
              console.log(
                `[Booking] deductToken also failed: ${deductResult.error}`,
              );
            }
          }
        }

        // Final fallback: if escrow still failed for ANY reason, try deductToken as last resort
        if (!escrowResult.success) {
          console.log(
            `[Booking] Escrow failed (${escrowResult.error}), final fallback to deductToken...`,
          );
          const deductResult = await deductToken(
            walletAddress,
            "call",
            walletChain,
          );
          if (deductResult.success) {
            console.log(
              `[Booking] deductToken succeeded: ${deductResult.txHash}`,
            );
            escrowResult = deductResult;
          }
        }

        if (escrowResult.success) {
          bookingRequest.tokenEscrowed = true;
          bookingRequest.tokenEscrowTxHash = escrowResult.txHash;
          await bookingRequest.save();

          // Record the escrow transaction
          const chainId = getChainId(walletChain as any);

          await Transaction.create({
            userId: req.userId,
            walletAddress,
            type: "token_spend",
            tokenAmount: 1,
            txHash: escrowResult.txHash,
            chain: walletChain,
            chainId,
            status: "confirmed",
            reason: "booking_escrow",
            description: `Token escrowed for booking request ${bookingRequest._id}`,
          });

          console.log(
            `[Booking] Token escrowed successfully, txHash: ${escrowResult.txHash}`,
          );
        } else {
          // If escrow fails, cancel the booking request
          console.error(`[Booking] Token escrow failed: ${escrowResult.error}`);
          await AppointmentRequest.findByIdAndDelete(bookingRequest._id);

          res.status(402).json({
            success: false,
            message:
              "Failed to charge MOMAI token for booking. Please ensure you have MOMAI tokens.",
            code: "ESCROW_FAILED",
            error: escrowResult.error,
            data: {
              walletAddress,
              chain: walletChain,
            },
          });
          return;
        }
      }

      // Only initiate booking immediately if no scheduled time or scheduled time is now/past
      const shouldCallNow =
        !finalScheduledFor || finalScheduledFor <= new Date();

      if (shouldCallNow) {
        await initiateBooking(bookingRequest, provider, req.user!);

        // Send in-progress notification (fire and forget)
        sendBookingInProgressNotification(
          req.user!,
          providerName || provider?.name || "provider",
        ).catch((err) =>
          console.error(
            "Failed to send booking in-progress notification:",
            err,
          ),
        );
      }

      res.status(201).json({
        success: true,
        message:
          scheduledMessage ||
          "Booking request created. 1 MOMAI token escrowed.",
        data: {
          bookingRequest,
          isScheduled: !!finalScheduledFor && finalScheduledFor > new Date(),
          scheduledFor: finalScheduledFor,
          tokenEscrowed: bookingRequest.tokenEscrowed,
        },
      });
    } catch (error) {
      console.error("Create booking request error:", error);
      res.status(500).json({
        success: false,
        message: "Error creating booking request",
      });
    }
  },
);

router.get(
  "/request/:id",
  [param("id").isMongoId().withMessage("Invalid request ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const bookingRequest = await AppointmentRequest.findOne({
        _id: req.params.id,
        user: req.userId,
      })
        .populate("provider", "name phone")
        .populate("bookedAppointment");

      if (!bookingRequest) {
        res.status(404).json({
          success: false,
          message: "Booking request not found",
        });
        return;
      }

      res.json({
        success: true,
        data: { bookingRequest },
      });
    } catch (error) {
      console.error("Get booking request error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching booking request",
      });
    }
  },
);

router.get("/requests", async (req: Request, res: Response): Promise<void> => {
  try {
    const { status } = req.query;

    const filter: Record<string, unknown> = { user: req.userId };
    if (status) filter.status = status;

    const bookingRequests = await AppointmentRequest.find(filter)
      .populate("provider", "name phone")
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: { bookingRequests },
    });
  } catch (error) {
    console.error("List booking requests error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching booking requests",
    });
  }
});

// Constants for cancellation limits
const FREE_CANCELLATION_LIMIT = 5; // Trial users get 5 free cancellations, then pay token
const SUBSCRIBER_CANCELLATION_LIMIT = 30; // Subscribers get 30 refunds to protect contract gas

router.post(
  "/request/:id/cancel",
  [param("id").isMongoId().withMessage("Invalid request ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const bookingRequest = await AppointmentRequest.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!bookingRequest) {
        res.status(404).json({
          success: false,
          message: "Booking request not found",
        });
        return;
      }

      if (bookingRequest.status === "cancelled") {
        res.status(400).json({
          success: false,
          message: "This booking has already been cancelled",
        });
        return;
      }

      if (bookingRequest.status === "in-progress" && bookingRequest.aiCallId) {
        // Retell.ai calls are handled via webhooks
        console.log("Cancelling in-progress booking:", bookingRequest.aiCallId);
      }

      const user = req.user!;
      const walletAddress = getUserWalletAddress(user);
      const walletChain = getUserWalletChain(user);

      // Cancelling a SUCCESS booking requires AI to call provider = costs token (no refund)
      const isSuccessBooking = bookingRequest.status === "success";

      const isFreeTier = user.subscription?.tier === "free";
      const isSubscriber =
        user.subscription?.tier === "pro" ||
        user.subscription?.tier === "pro_plus";

      // Track cancellation counts
      const freeCancellationsUsed = user.freeCancellationsUsed || 0;
      let subscriberCancellationsUsed = user.subscriberCancellationsUsed || 0;

      // Reset subscriber cancellations monthly
      const now = new Date();
      const resetDate = user.subscriberCancellationsResetDate;
      if (isSubscriber && resetDate && resetDate < now) {
        // Reset the counter
        subscriberCancellationsUsed = 0;
        await User.findByIdAndUpdate(req.userId, {
          subscriberCancellationsUsed: 0,
          subscriberCancellationsResetDate: new Date(
            now.getFullYear(),
            now.getMonth() + 1,
            1,
          ),
        });
      }

      // If cancelling a successful booking, AI needs to call = escrow token (refund if AI fails)
      if (isSuccessBooking) {
        // Check if user has tokens for the cancellation call
        if (isTokenConfigured(walletChain) && walletAddress) {
          const userHasTokens = await hasTokens(walletAddress, walletChain);
          if (!userHasTokens) {
            const balance = await getTokenBalance(walletAddress, walletChain);
            res.status(402).json({
              success: false,
              message:
                "Cancelling a confirmed appointment requires 1 MOMAI token for the AI to call the provider.",
              code: "INSUFFICIENT_TOKENS",
              data: {
                balance,
                required: 1,
                walletAddress,
                chain: walletChain,
              },
            });
            return;
          }

          // Escrow token for the cancellation call (will be refunded if AI fails)
          const cancelEscrowId =
            bookingRequest._id.toString() + "_cancel_" + Date.now();
          const escrowResult = await escrowTokenForBooking(
            walletAddress,
            cancelEscrowId,
            walletChain,
          );

          if (!escrowResult.success) {
            res.status(402).json({
              success: false,
              message:
                "Failed to escrow token for cancellation. Please ensure you have approved the escrow contract.",
              code: escrowResult.error?.includes("approve")
                ? "NEEDS_APPROVAL"
                : "ESCROW_FAILED",
              error: escrowResult.error,
            });
            return;
          }

          // Track the cancel escrow on the booking
          bookingRequest.cancelEscrowed = true;
          bookingRequest.cancelEscrowTxHash = escrowResult.txHash;

          console.log(
            `[Cancel Success Booking] Token escrowed for cancellation call of booking ${bookingRequest._id}, escrowId: ${cancelEscrowId}`,
          );

          // Set status to pending so AI can make the cancel call
          // Store original details and mark as cancel request
          const originalDetails = bookingRequest.requestDetails;
          bookingRequest.status = "pending";
          bookingRequest.requestDetails = `[CANCEL APPOINTMENT] Original request: ${originalDetails}`;
          await bookingRequest.save();

          // TODO: Trigger AI call to cancel with provider
          // The webhook handler should:
          // - On success: release token to treasury, set status to "cancelled"
          // - On failure: refund token to user, set status back to "success"

          res.json({
            success: true,
            message:
              "Cancellation request submitted. AI will call the provider to cancel. 1 MOMAI token escrowed (refunded if cancellation fails).",
            data: {
              bookingRequest,
              tokenEscrowed: true,
              escrowTxHash: escrowResult.txHash,
            },
          });
          return;
        }
      }

      // Determine cancellation behavior for pending/in-progress bookings
      let cancellationCostsToken = false; // For trial users after 5
      let subscriberHitLimit = false; // For subscribers after 30

      if (isFreeTier && bookingRequest.tokenEscrowed) {
        // Trial user logic: 5 free, then costs token
        if (freeCancellationsUsed >= FREE_CANCELLATION_LIMIT) {
          cancellationCostsToken = true;

          // Check if user has tokens
          const tokenBalance = await getTokenBalance(
            walletAddress || "",
            walletChain,
          );
          if (tokenBalance < 1) {
            res.status(402).json({
              success: false,
              message: `You've used all ${FREE_CANCELLATION_LIMIT} free cancellations. Additional cancellations cost 1 MOMAI token, but you don't have enough tokens.`,
              code: "NEED_TOKENS",
              data: {
                freeCancellationsUsed,
                freeCancellationLimit: FREE_CANCELLATION_LIMIT,
                tokenBalance,
              },
            });
            return;
          }
        }
      } else if (isSubscriber && bookingRequest.tokenEscrowed) {
        // Subscriber logic: 30 refunds to protect gas, then email support
        if (subscriberCancellationsUsed >= SUBSCRIBER_CANCELLATION_LIMIT) {
          subscriberHitLimit = true;
          res.status(402).json({
            success: false,
            message: `You've reached the maximum ${SUBSCRIBER_CANCELLATION_LIMIT} cancellations this billing period. Please contact support for assistance.`,
            code: "SUBSCRIBER_LIMIT_REACHED",
            data: {
              subscriberCancellationsUsed,
              subscriberCancellationLimit: SUBSCRIBER_CANCELLATION_LIMIT,
              contactEmail: "blake@bitsyouneed.com",
            },
          });
          return;
        }
      }

      // Process the cancellation
      let refundResult: {
        success: boolean;
        txHash?: string;
        error?: string;
      } | null = null;
      const chainId = getChainId(walletChain as any);

      if (bookingRequest.tokenEscrowed) {
        if (cancellationCostsToken) {
          // Trial user exceeded 5 free - charge the token (release to treasury)
          console.log(
            `[Booking Cancel] Trial user exceeded free cancellations, charging token for booking ${bookingRequest._id}`,
          );

          const { releaseTokenToTreasury } =
            await import("../services/momaiToken");
          const releaseResult = await releaseTokenToTreasury(
            bookingRequest._id.toString(),
            walletChain,
          );

          if (releaseResult.success) {
            bookingRequest.tokenEscrowed = false;
            console.log(
              `[Booking Cancel] Token charged, txHash: ${releaseResult.txHash}`,
            );

            await Transaction.create({
              userId: req.userId,
              walletAddress,
              type: "token_spend",
              tokenAmount: 1,
              txHash: releaseResult.txHash,
              chain: walletChain,
              chainId,
              status: "confirmed",
              reason: "cancellation_fee",
              description: `Token charged for cancellation (exceeded ${FREE_CANCELLATION_LIMIT} free cancellations)`,
            });
          }
        } else {
          // Refund the token (trial within 5, or subscriber within 30)
          console.log(
            `[Booking Cancel] Refunding token for booking ${bookingRequest._id} to ${walletAddress}`,
          );

          const { refundTokenForBooking } =
            await import("../services/momaiToken");
          refundResult = await refundTokenForBooking(
            walletAddress || "",
            bookingRequest._id.toString(),
            walletChain,
          );

          if (refundResult.success) {
            bookingRequest.tokenEscrowed = false;
            bookingRequest.tokenRefundTxHash = refundResult.txHash;
            console.log(
              `[Booking Cancel] Token refunded, txHash: ${refundResult.txHash}`,
            );

            await Transaction.create({
              userId: req.userId,
              walletAddress,
              type: "token_receive",
              tokenAmount: 1,
              txHash: refundResult.txHash,
              chain: walletChain,
              chainId,
              status: "confirmed",
              reason: "booking_refund",
              description: `Token refunded for cancelled booking request ${bookingRequest._id}`,
            });

            // Increment cancellation counter
            if (isFreeTier) {
              await User.findByIdAndUpdate(req.userId, {
                $inc: { freeCancellationsUsed: 1 },
              });
            } else if (isSubscriber) {
              const updateData: Record<string, unknown> = {
                $inc: { subscriberCancellationsUsed: 1 },
              };
              // Set reset date if not set
              if (!user.subscriberCancellationsResetDate) {
                updateData.subscriberCancellationsResetDate = new Date(
                  now.getFullYear(),
                  now.getMonth() + 1,
                  1,
                );
              }
              await User.findByIdAndUpdate(req.userId, updateData);
            }
          } else {
            console.error(
              `[Booking Cancel] Token refund failed: ${refundResult.error}`,
            );
          }
        }
      }

      bookingRequest.status = "cancelled";
      await bookingRequest.save();

      // Build response message
      let message = "Booking request cancelled";
      if (refundResult?.success) {
        if (isFreeTier) {
          const remaining =
            FREE_CANCELLATION_LIMIT - (freeCancellationsUsed + 1);
          message = `Booking cancelled. Token refunded. You have ${remaining} free cancellation${remaining !== 1 ? "s" : ""} remaining.`;
        } else if (isSubscriber) {
          const remaining =
            SUBSCRIBER_CANCELLATION_LIMIT - (subscriberCancellationsUsed + 1);
          message = `Booking cancelled. Token refunded. (${remaining} refunds remaining this period)`;
        } else {
          message = "Booking cancelled. Your MOMAI token has been refunded.";
        }
      } else if (cancellationCostsToken) {
        message =
          "Booking cancelled. 1 MOMAI token was charged (free cancellations exceeded).";
      }

      res.json({
        success: true,
        message,
        data: {
          bookingRequest,
          tokenRefunded: refundResult?.success || false,
          tokenCharged: cancellationCostsToken,
          refundTxHash: refundResult?.txHash,
          // Trial user info
          freeCancellationsUsed: isFreeTier
            ? freeCancellationsUsed + (refundResult?.success ? 1 : 0)
            : undefined,
          freeCancellationsRemaining: isFreeTier
            ? Math.max(0, FREE_CANCELLATION_LIMIT - freeCancellationsUsed - 1)
            : undefined,
          // Subscriber info
          subscriberCancellationsUsed: isSubscriber
            ? subscriberCancellationsUsed + (refundResult?.success ? 1 : 0)
            : undefined,
          subscriberCancellationsRemaining: isSubscriber
            ? Math.max(
                0,
                SUBSCRIBER_CANCELLATION_LIMIT - subscriberCancellationsUsed - 1,
              )
            : undefined,
        },
      });
    } catch (error) {
      console.error("Cancel booking request error:", error);
      res.status(500).json({
        success: false,
        message: "Error cancelling booking request",
      });
    }
  },
);

router.post(
  "/request/:id/reschedule",
  [
    param("id").isMongoId().withMessage("Invalid request ID"),
    body("scheduledFor").notEmpty().withMessage("Scheduled time is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const bookingRequest = await AppointmentRequest.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!bookingRequest) {
        res.status(404).json({
          success: false,
          message: "Booking request not found",
        });
        return;
      }

      const user = req.user!;
      const walletAddress = getUserWalletAddress(user);
      const walletChain = getUserWalletChain(user);

      // Determine if this reschedule requires a new AI call (costs token)
      const requiresAICall = bookingRequest.status === "success";

      // For pending/failed/no-answer - just update schedule (no token needed)
      // For success - AI needs to call provider to reschedule (costs token)
      if (
        !["pending", "failed", "no-answer", "success"].includes(
          bookingRequest.status,
        )
      ) {
        res.status(400).json({
          success: false,
          message: `Cannot reschedule a request with status: ${bookingRequest.status}`,
        });
        return;
      }

      const newScheduledFor = new Date(req.body.scheduledFor);

      if (newScheduledFor <= new Date()) {
        res.status(400).json({
          success: false,
          message: "Scheduled time must be in the future",
        });
        return;
      }

      // If booking was successful, rescheduling requires AI call = costs token (escrowed, refund if AI fails)
      let tokenEscrowed = false;
      let escrowTxHash: string | undefined;

      if (requiresAICall && walletAddress) {
        // Check if user has tokens
        if (isTokenConfigured(walletChain)) {
          const userHasTokens = await hasTokens(walletAddress, walletChain);
          if (!userHasTokens) {
            const balance = await getTokenBalance(walletAddress, walletChain);
            res.status(402).json({
              success: false,
              message:
                "Rescheduling a confirmed appointment requires 1 MOMAI token for the AI to call the provider.",
              code: "INSUFFICIENT_TOKENS",
              data: {
                balance,
                required: 1,
                walletAddress,
                chain: walletChain,
              },
            });
            return;
          }

          // Escrow token for the reschedule call (will be refunded if AI fails)
          const rescheduleEscrowId =
            bookingRequest._id.toString() + "_reschedule_" + Date.now();
          const escrowResult = await escrowTokenForBooking(
            walletAddress,
            rescheduleEscrowId,
            walletChain,
          );

          if (!escrowResult.success) {
            res.status(402).json({
              success: false,
              message:
                "Failed to escrow token for reschedule. Please ensure you have approved the escrow contract.",
              code: escrowResult.error?.includes("approve")
                ? "NEEDS_APPROVAL"
                : "ESCROW_FAILED",
              error: escrowResult.error,
            });
            return;
          }

          // Track the reschedule escrow on the booking
          bookingRequest.rescheduleEscrowed = true;
          bookingRequest.rescheduleEscrowTxHash = escrowResult.txHash;
          tokenEscrowed = true;
          escrowTxHash = escrowResult.txHash;

          console.log(
            `[Reschedule Success Booking] Token escrowed for reschedule call of booking ${bookingRequest._id}, escrowId: ${rescheduleEscrowId}`,
          );
        }
      }

      bookingRequest.scheduledFor = newScheduledFor;

      // If it was a success booking, set back to pending for AI to make reschedule call
      if (requiresAICall) {
        const originalDetails = bookingRequest.requestDetails;
        bookingRequest.status = "pending";
        bookingRequest.requestDetails = `[RESCHEDULE APPOINTMENT to ${newScheduledFor.toISOString()}] Original request: ${originalDetails}`;

        // TODO: Trigger AI call to reschedule with provider
        // The webhook handler should:
        // - On success: release token to treasury, set status to "success"
        // - On failure: refund token to user, set status back to "success" with original time
      } else {
        bookingRequest.status = "pending";
      }

      if (bookingRequest.businessHours) {
        bookingRequest.businessHours.nextOpenTime = newScheduledFor;
      }

      await bookingRequest.save();

      res.json({
        success: true,
        message: requiresAICall
          ? `Reschedule request submitted. AI will call the provider. 1 MOMAI token escrowed (refunded if reschedule fails).`
          : `Booking rescheduled for ${formatScheduledTime(newScheduledFor)}`,
        data: {
          bookingRequest,
          tokenEscrowed,
          escrowTxHash,
        },
      });
    } catch (error) {
      console.error("Reschedule booking request error:", error);
      res.status(500).json({
        success: false,
        message: "Error rescheduling booking request",
      });
    }
  },
);

router.post(
  "/request/:id/retry",
  [
    param("id").isMongoId().withMessage("Invalid request ID"),
    body("contactMethod").optional().isIn(["call", "sms"]),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const bookingRequest = await AppointmentRequest.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!bookingRequest) {
        res.status(404).json({
          success: false,
          message: "Booking request not found",
        });
        return;
      }

      if (!["failed", "no-answer"].includes(bookingRequest.status)) {
        res.status(400).json({
          success: false,
          message: "Can only retry failed or no-answer requests",
        });
        return;
      }

      if (bookingRequest.attempts.length >= bookingRequest.maxAttempts) {
        res.status(400).json({
          success: false,
          message: "Maximum retry attempts reached",
        });
        return;
      }

      if (req.body.contactMethod) {
        bookingRequest.contactMethod = req.body.contactMethod;
      }

      bookingRequest.status = "pending";
      await bookingRequest.save();

      let provider: IProvider | null = null;
      if (bookingRequest.provider) {
        provider = await Provider.findById(bookingRequest.provider);
      }

      await initiateBooking(bookingRequest, provider, req.user!);

      res.json({
        success: true,
        message: "Booking request retry initiated",
        data: { bookingRequest },
      });
    } catch (error) {
      console.error("Retry booking request error:", error);
      res.status(500).json({
        success: false,
        message: "Error retrying booking request",
      });
    }
  },
);

// Try booking with a new provider - transfers escrowed token to new booking
router.post(
  "/request/:id/try-new-provider",
  [
    param("id").isMongoId().withMessage("Invalid request ID"),
    body("providerPhone")
      .trim()
      .notEmpty()
      .withMessage("Provider phone is required"),
    body("providerName").optional().trim(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const originalBooking = await AppointmentRequest.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!originalBooking) {
        res.status(404).json({
          success: false,
          message: "Booking request not found",
        });
        return;
      }

      // Only allow this for failed bookings with escrowed tokens
      if (originalBooking.status !== "failed") {
        res.status(400).json({
          success: false,
          message: "Can only try new provider for failed bookings",
        });
        return;
      }

      if (!originalBooking.tokenEscrowed || originalBooking.tokenRefunded) {
        res.status(400).json({
          success: false,
          message: "No escrowed token available for this booking",
        });
        return;
      }

      const { providerPhone, providerName, businessHours } = req.body;

      // Mark original booking as cancelled (user chose new provider)
      originalBooking.status = "cancelled";
      originalBooking.resultNotes = `User chose to try new provider: ${providerName || providerPhone}`;
      // Transfer escrow tracking to new booking
      const escrowTxHash = originalBooking.tokenEscrowTxHash;
      originalBooking.tokenEscrowed = false; // Clear from original
      originalBooking.tokenEscrowTxHash = undefined;
      await originalBooking.save();

      // Create new booking request with the same escrowed token
      const newBookingRequest = new AppointmentRequest({
        user: req.userId,
        providerName: providerName,
        providerPhone: providerPhone,
        requestDetails: originalBooking.requestDetails,
        preferredDates: originalBooking.preferredDates,
        serviceType: originalBooking.serviceType,
        estimatedDuration: originalBooking.estimatedDuration,
        contactMethod: originalBooking.contactMethod,
        businessHours: businessHours,
        isMomMe: originalBooking.isMomMe,
        // Transfer the escrowed token to this booking
        tokenEscrowed: true,
        tokenEscrowTxHash: escrowTxHash,
      });

      await newBookingRequest.save();

      // Initiate the new booking call
      await initiateBooking(newBookingRequest, null, req.user!);

      res.json({
        success: true,
        message: "New booking started with your escrowed token",
        data: {
          bookingRequest: newBookingRequest,
          originalBookingId: originalBooking._id,
        },
      });
    } catch (error) {
      console.error("Try new provider error:", error);
      res.status(500).json({
        success: false,
        message: "Error starting new booking",
      });
    }
  },
);

async function initiateBooking(
  bookingRequest: IAppointmentRequest,
  provider: IProvider | null,
  user: IUser,
): Promise<unknown> {
  const MAX_IMMEDIATE_RETRIES = 2;

  for (let attempt = 0; attempt <= MAX_IMMEDIATE_RETRIES; attempt++) {
    try {
      bookingRequest.status = "in-progress";

      const attemptRecord: {
        attemptedAt: Date;
        method: "call" | "sms";
        service?: "twilio" | "retell";
        callId?: string;
        status?: string;
        notes?: string;
      } = {
        attemptedAt: new Date(),
        method: bookingRequest.contactMethod,
      };

      let result;

      if (bookingRequest.contactMethod === "sms") {
        attemptRecord.service = "twilio";
        result = await twilioService.sendBookingRequest(bookingRequest, provider);
        attemptRecord.callId = result.messageId;
        attemptRecord.status = result.status;
        bookingRequest.aiService = "twilio";
        bookingRequest.aiCallId = result.messageId;
      } else {
        // Use Retell.ai for AI phone calls
        attemptRecord.service = "retell";
        result = await retellService.sendBookingRequest(
          bookingRequest,
          provider,
          user,
        );
        attemptRecord.callId = result.callId;
        attemptRecord.status = result.status;
        bookingRequest.aiService = "retell";
        bookingRequest.aiCallId = result.callId;
      }

      bookingRequest.attempts.push(attemptRecord);
      await bookingRequest.save();

      return result;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : "Unknown error";
      console.error(`Initiate booking error (attempt ${attempt + 1}/${MAX_IMMEDIATE_RETRIES + 1}):`, errMsg);

      bookingRequest.attempts.push({
        attemptedAt: new Date(),
        method: bookingRequest.contactMethod,
        status: "error",
        notes: `Attempt ${attempt + 1} failed: ${errMsg}`,
      });

      if (attempt < MAX_IMMEDIATE_RETRIES) {
        // Transient error — wait briefly and retry
        const backoffMs = (attempt + 1) * 2000; // 2s, 4s
        console.log(`[Booking] Retrying in ${backoffMs}ms...`);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }

      // All retries exhausted — schedule a deferred retry instead of marking failed
      console.log(
        `[Booking] All immediate retries failed for ${bookingRequest._id}. Scheduling deferred retry in 5 minutes.`,
      );
      bookingRequest.status = "pending";
      bookingRequest.scheduledFor = new Date(Date.now() + 5 * 60 * 1000);
      bookingRequest.resultNotes = `Call initiation failed after ${MAX_IMMEDIATE_RETRIES + 1} attempts — will retry in 5 minutes`;
      await bookingRequest.save();

      throw error;
    }
  }
}

export default router;

import express, { Request, Response } from "express";
import { body, query } from "express-validator";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";
import TokenSpend from "../models/TokenSpend";
import Transaction from "../models/Transaction";
import { getTokenContractAddress } from "../services/momaiToken";

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// Log a token spend
router.post(
  "/log",
  [
    body("txHash").notEmpty().withMessage("Transaction hash is required"),
    body("reason")
      .isIn(["call", "cancel", "reschedule"])
      .withMessage("Reason must be call, cancel, or reschedule"),
    body("walletAddress").notEmpty().withMessage("Wallet address is required"),
    body("chain").optional().isString(),
    body("chainId").optional().isNumeric(),
    body("amount").optional().isNumeric(),
    body("providerId").optional().isString(),
    body("providerName").optional().isString(),
    body("appointmentRequestId").optional().isString(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        txHash,
        reason,
        walletAddress,
        chain = "avalancheFuji",
        chainId = 43113,
        amount = 1,
        providerId,
        providerName,
        appointmentRequestId,
      } = req.body;

      const userId = req.user!._id;

      // Check if this tx was already logged
      const existing = await TokenSpend.findOne({
        txHash: txHash.toLowerCase(),
      });
      if (existing) {
        res.status(400).json({
          success: false,
          message: "This transaction has already been logged",
        });
        return;
      }

      // Get token contract address
      const tokenAddress = getTokenContractAddress(chain) || "";

      // Create the token spend record
      const tokenSpend = new TokenSpend({
        userId,
        walletAddress: walletAddress.toLowerCase(),
        txHash: txHash.toLowerCase(),
        reason,
        amount,
        chain,
        chainId,
        tokenAddress,
        providerId,
        providerName,
        appointmentRequestId,
      });

      await tokenSpend.save();

      // Also record in unified Transaction history
      await Transaction.create({
        userId,
        walletAddress: walletAddress.toLowerCase(),
        type: "token_spend",
        status: "confirmed",
        txHash: txHash.toLowerCase(),
        chain,
        chainId,
        tokenAmount: amount,
        tokenSymbol: "MOMAI",
        reason,
        description: `Spent ${amount} MOMAI token${amount > 1 ? "s" : ""} for ${reason}${providerName ? ` (${providerName})` : ""}`,
        appointmentId: appointmentRequestId,
        confirmedAt: new Date(),
      });

      console.log(
        `[TokenSpend] Logged: ${reason} - ${amount} MOMAI from ${walletAddress}, tx: ${txHash}`,
      );

      res.json({
        success: true,
        message: "Token spend logged successfully",
        data: {
          id: tokenSpend._id,
          txHash: tokenSpend.txHash,
          reason: tokenSpend.reason,
          amount: tokenSpend.amount,
          createdAt: tokenSpend.createdAt,
        },
      });
    } catch (error) {
      console.error("Token spend log error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to log token spend",
      });
    }
  },
);

// Get token spend history for the current user
router.get(
  "/history",
  [
    query("limit").optional().isNumeric(),
    query("offset").optional().isNumeric(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!._id;
      const limit = parseInt(req.query.limit as string) || 50;
      const offset = parseInt(req.query.offset as string) || 0;

      const [spends, total] = await Promise.all([
        TokenSpend.find({ userId })
          .sort({ createdAt: -1 })
          .skip(offset)
          .limit(limit)
          .lean(),
        TokenSpend.countDocuments({ userId }),
      ]);

      // Calculate total tokens spent
      const totalSpent = await TokenSpend.aggregate([
        { $match: { userId } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]);

      res.json({
        success: true,
        data: {
          spends: spends.map((s) => ({
            id: s._id,
            txHash: s.txHash,
            reason: s.reason,
            amount: s.amount,
            chain: s.chain,
            providerName: s.providerName,
            createdAt: s.createdAt,
          })),
          pagination: {
            total,
            limit,
            offset,
            hasMore: offset + spends.length < total,
          },
          summary: {
            totalSpent: totalSpent[0]?.total || 0,
            totalTransactions: total,
          },
        },
      });
    } catch (error) {
      console.error("Token spend history error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch token spend history",
      });
    }
  },
);

// Get token spend by txHash
router.get(
  "/tx/:txHash",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { txHash } = req.params;
      const userId = req.user!._id;

      const spend = await TokenSpend.findOne({
        txHash: txHash.toLowerCase(),
        userId,
      }).lean();

      if (!spend) {
        res.status(404).json({
          success: false,
          message: "Token spend not found",
        });
        return;
      }

      res.json({
        success: true,
        data: spend,
      });
    } catch (error) {
      console.error("Token spend lookup error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch token spend",
      });
    }
  },
);

export default router;

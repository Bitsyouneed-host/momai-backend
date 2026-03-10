import express, { Request, Response, NextFunction } from "express";
import { ethers } from "ethers";
import User from "../models/User";
import AppointmentRequest from "../models/AppointmentRequest";
import Transaction from "../models/Transaction";
import { getTokenBalance, isTokenConfigured } from "../services/momaiToken";
import { getUserWalletAddress, getUserWalletChain } from "../utils/wallet";
import config from "../config/env";

const router = express.Router();

// AdminRegistry ABI - only the isAdmin function
const ADMIN_REGISTRY_ABI = [
  "function isAdmin(address account) external view returns (bool)",
];

// Get AdminRegistry address from env
const ADMIN_REGISTRY_ADDRESS = process.env.ADMIN_REGISTRY_ADDRESS_FUJI;
const AVAX_FUJI_RPC = "https://api.avax-test.network/ext/bc/C/rpc";

// Verify wallet signature and check admin status on-chain
async function verifyAdminAuth(
  authToken: string,
): Promise<{ valid: boolean; address?: string }> {
  try {
    // Decode the auth token
    const decoded = JSON.parse(Buffer.from(authToken, "base64").toString());
    const { address, timestamp, signature } = decoded;

    // Check timestamp is within 24 hours
    const now = Date.now();
    const tokenAge = now - timestamp;
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours

    if (tokenAge > maxAge) {
      console.log("[Admin Auth] Token expired");
      return { valid: false };
    }

    // Verify the signature
    const message = `Sign in to MOM AI Admin Panel\n\nAddress: ${address}\nTimestamp: ${timestamp}`;
    const recoveredAddress = ethers.verifyMessage(message, signature);

    if (recoveredAddress.toLowerCase() !== address.toLowerCase()) {
      console.log("[Admin Auth] Signature verification failed");
      return { valid: false };
    }

    // Check admin status on-chain
    if (!ADMIN_REGISTRY_ADDRESS) {
      console.log(
        "[Admin Auth] AdminRegistry not configured, falling back to legacy auth",
      );
      return { valid: false };
    }

    const provider = new ethers.JsonRpcProvider(AVAX_FUJI_RPC);
    const contract = new ethers.Contract(
      ADMIN_REGISTRY_ADDRESS,
      ADMIN_REGISTRY_ABI,
      provider,
    );
    const isAdmin = await contract.isAdmin(address);

    if (!isAdmin) {
      console.log(
        `[Admin Auth] Address ${address} is not an admin in registry`,
      );
      return { valid: false };
    }

    console.log(`[Admin Auth] Verified admin: ${address}`);
    return { valid: true, address };
  } catch (error) {
    console.error("[Admin Auth] Verification error:", error);
    return { valid: false };
  }
}

// Admin authentication middleware - requires on-chain verification via AdminRegistry
const adminAuth = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const walletAuth = req.headers["x-admin-auth"] as string;

  if (!walletAuth) {
    res.status(401).json({
      success: false,
      message: "Unauthorized - Admin wallet authentication required",
    });
    return;
  }

  const result = await verifyAdminAuth(walletAuth);
  if (result.valid) {
    // Store admin address in request for logging
    (req as any).adminAddress = result.address;
    next();
    return;
  }

  res.status(401).json({
    success: false,
    message:
      "Unauthorized - Invalid admin credentials or not registered in AdminRegistry",
  });
};

router.use(adminAuth);

// GET /admin/stats - Dashboard statistics
router.get("/stats", async (req: Request, res: Response): Promise<void> => {
  try {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const thisWeek = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // User stats
    const totalUsers = await User.countDocuments();
    const activeUsers = await User.countDocuments({ isActive: true });

    // Subscription breakdown
    const subscriptionStats = await User.aggregate([
      {
        $group: {
          _id: "$subscription.tier",
          count: { $sum: 1 },
        },
      },
    ]);

    const subscriptions = {
      free: 0,
      pro: 0,
      pro_plus: 0,
    };
    subscriptionStats.forEach((s) => {
      if (s._id && subscriptions.hasOwnProperty(s._id)) {
        subscriptions[s._id as keyof typeof subscriptions] = s.count;
      }
    });

    // Booking stats
    const bookingsToday = await AppointmentRequest.countDocuments({
      createdAt: { $gte: today },
    });
    const bookingsThisWeek = await AppointmentRequest.countDocuments({
      createdAt: { $gte: thisWeek },
    });
    const bookingsThisMonth = await AppointmentRequest.countDocuments({
      createdAt: { $gte: thisMonth },
    });

    // Success rate
    const totalBookings = await AppointmentRequest.countDocuments();
    const successfulBookings = await AppointmentRequest.countDocuments({
      status: "success",
    });
    const successRate =
      totalBookings > 0
        ? Math.round((successfulBookings / totalBookings) * 100)
        : 0;

    // Booking status breakdown
    const bookingStatusStats = await AppointmentRequest.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]);

    // Transaction stats
    const totalTransactions = await Transaction.countDocuments();
    const tokensMinted = await Transaction.aggregate([
      { $match: { type: "token_mint", status: "confirmed" } },
      { $group: { _id: null, total: { $sum: "$tokenAmount" } } },
    ]);
    const tokensSpent = await Transaction.aggregate([
      { $match: { type: "token_spend", status: "confirmed" } },
      { $group: { _id: null, total: { $sum: "$tokenAmount" } } },
    ]);

    // Recent activity
    const recentBookings = await AppointmentRequest.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .populate("user", "email firstName lastName")
      .select("providerName status createdAt contactMethod");

    const recentUsers = await User.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .select("email firstName lastName subscription.tier createdAt");

    res.json({
      success: true,
      data: {
        users: {
          total: totalUsers,
          active: activeUsers,
        },
        subscriptions,
        bookings: {
          today: bookingsToday,
          thisWeek: bookingsThisWeek,
          thisMonth: bookingsThisMonth,
          total: totalBookings,
          successful: successfulBookings,
          successRate,
          byStatus: bookingStatusStats.reduce(
            (acc, s) => {
              acc[s._id] = s.count;
              return acc;
            },
            {} as Record<string, number>,
          ),
        },
        tokens: {
          totalMinted: tokensMinted[0]?.total || 0,
          totalSpent: tokensSpent[0]?.total || 0,
        },
        transactions: {
          total: totalTransactions,
        },
        recent: {
          bookings: recentBookings,
          users: recentUsers,
        },
      },
    });
  } catch (error) {
    console.error("Admin stats error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching admin stats",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// GET /admin/analytics - Time-series analytics data
router.get("/analytics", async (req: Request, res: Response): Promise<void> => {
  try {
    const now = new Date();
    const defaultStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const startDate = req.query.startDate
      ? new Date(req.query.startDate as string)
      : defaultStart;
    const endDate = req.query.endDate
      ? new Date(req.query.endDate as string)
      : now;
    const granularity = (req.query.granularity as string) || "day";

    const validGranularities = ["day", "week", "month"];
    if (!validGranularities.includes(granularity)) {
      res.status(400).json({
        success: false,
        message: "Invalid granularity. Must be one of: day, week, month",
      });
      return;
    }

    const dateMatch = { createdAt: { $gte: startDate, $lte: endDate } };

    const [
      userGrowthRaw,
      bookingVolumeRaw,
      bookingSuccessRateRaw,
      bookingsByStatusRaw,
      bookingsByContactMethodRaw,
      tokenEconomicsRaw,
      subscriptionDistributionRaw,
    ] = await Promise.all([
      // User growth over time
      User.aggregate([
        { $match: dateMatch },
        {
          $group: {
            _id: {
              $dateTrunc: { date: "$createdAt", unit: granularity },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),

      // Booking volume over time
      AppointmentRequest.aggregate([
        { $match: dateMatch },
        {
          $group: {
            _id: {
              $dateTrunc: { date: "$createdAt", unit: granularity },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),

      // Booking success rate over time
      AppointmentRequest.aggregate([
        { $match: dateMatch },
        {
          $group: {
            _id: {
              $dateTrunc: { date: "$createdAt", unit: granularity },
            },
            total: { $sum: 1 },
            successful: {
              $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] },
            },
          },
        },
        {
          $addFields: {
            successRate: {
              $cond: [
                { $eq: ["$total", 0] },
                0,
                {
                  $round: [
                    {
                      $multiply: [{ $divide: ["$successful", "$total"] }, 100],
                    },
                    1,
                  ],
                },
              ],
            },
          },
        },
        { $sort: { _id: 1 } },
      ]),

      // Bookings by status
      AppointmentRequest.aggregate([
        { $match: dateMatch },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),

      // Bookings by contact method
      AppointmentRequest.aggregate([
        { $match: dateMatch },
        { $group: { _id: "$contactMethod", count: { $sum: 1 } } },
      ]),

      // Token economics over time
      Transaction.aggregate([
        {
          $match: {
            createdAt: { $gte: startDate, $lte: endDate },
            status: "confirmed",
            type: { $in: ["token_mint", "token_spend"] },
          },
        },
        {
          $group: {
            _id: {
              date: { $dateTrunc: { date: "$createdAt", unit: granularity } },
              type: "$type",
            },
            total: { $sum: "$tokenAmount" },
          },
        },
        { $sort: { "_id.date": 1 } },
      ]),

      // Subscription distribution (current snapshot)
      User.aggregate([
        { $group: { _id: "$subscription.tier", count: { $sum: 1 } } },
      ]),
    ]);

    // Format user growth
    const userGrowth = userGrowthRaw.map((item) => ({
      date: item._id.toISOString().split("T")[0],
      count: item.count,
    }));

    // Format booking volume
    const bookingVolume = bookingVolumeRaw.map((item) => ({
      date: item._id.toISOString().split("T")[0],
      count: item.count,
    }));

    // Format booking success rate
    const bookingSuccessRate = bookingSuccessRateRaw.map((item) => ({
      date: item._id.toISOString().split("T")[0],
      total: item.total,
      successful: item.successful,
      successRate: item.successRate,
    }));

    // Format bookings by status
    const bookingsByStatus = bookingsByStatusRaw.map((item) => ({
      status: item._id || "unknown",
      count: item.count,
    }));

    // Format bookings by contact method
    const bookingsByContactMethod = bookingsByContactMethodRaw.map((item) => ({
      method: item._id || "unknown",
      count: item.count,
    }));

    // Format token economics - reshape into date-based entries
    const tokenDateMap: Record<string, { minted: number; spent: number }> = {};
    tokenEconomicsRaw.forEach((item) => {
      const date = item._id.date.toISOString().split("T")[0];
      if (!tokenDateMap[date]) {
        tokenDateMap[date] = { minted: 0, spent: 0 };
      }
      if (item._id.type === "token_mint") {
        tokenDateMap[date].minted = item.total;
      } else if (item._id.type === "token_spend") {
        tokenDateMap[date].spent = item.total;
      }
    });
    const tokenEconomics = Object.entries(tokenDateMap)
      .map(([date, values]) => ({ date, ...values }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // Format subscription distribution
    const subscriptionDistribution = subscriptionDistributionRaw.map(
      (item) => ({
        tier: item._id || "free",
        count: item.count,
      }),
    );

    res.json({
      success: true,
      data: {
        userGrowth,
        bookingVolume,
        bookingSuccessRate,
        bookingsByStatus,
        bookingsByContactMethod,
        tokenEconomics,
        subscriptionDistribution,
      },
    });
  } catch (error) {
    console.error("Admin analytics error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching analytics",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// GET /admin/users - Paginated users list
router.get("/users", async (req: Request, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = {};

    if (req.query.tier) {
      filter["subscription.tier"] = req.query.tier;
    }
    if (req.query.authMethod) {
      filter.authMethod = req.query.authMethod;
    }
    if (req.query.search) {
      const search = req.query.search as string;
      filter.$or = [
        { email: { $regex: search, $options: "i" } },
        { firstName: { $regex: search, $options: "i" } },
        { lastName: { $regex: search, $options: "i" } },
        { walletAddress: { $regex: search, $options: "i" } },
        { "generatedWallet.address": { $regex: search, $options: "i" } },
      ];
    }

    const users = await User.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .select(
        "-password -generatedWallet.encryptedPrivateKey -generatedWallet.encryptedMnemonic",
      );

    const total = await User.countDocuments(filter);

    // Get token balances for each user
    const usersWithBalances = await Promise.all(
      users.map(async (user) => {
        const walletAddress = getUserWalletAddress(user);
        const walletChain = getUserWalletChain(user);
        let tokenBalance = 0;

        if (walletAddress && isTokenConfigured(walletChain)) {
          try {
            tokenBalance = await getTokenBalance(walletAddress, walletChain);
          } catch (e) {
            // Ignore balance fetch errors
          }
        }

        return {
          ...user.toObject(),
          tokenBalance,
          walletAddress,
        };
      }),
    );

    res.json({
      success: true,
      data: {
        users: usersWithBalances,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error("Admin users error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching users",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// GET /admin/users/:id - Single user details
router.get("/users/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.params.id).select(
      "-password -generatedWallet.encryptedPrivateKey -generatedWallet.encryptedMnemonic",
    );

    if (!user) {
      res.status(404).json({
        success: false,
        message: "User not found",
      });
      return;
    }

    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);
    let tokenBalance = 0;

    if (walletAddress && isTokenConfigured(walletChain)) {
      try {
        tokenBalance = await getTokenBalance(walletAddress, walletChain);
      } catch (e) {
        // Ignore balance fetch errors
      }
    }

    // Get user's booking history
    const bookings = await AppointmentRequest.find({ user: user._id })
      .sort({ createdAt: -1 })
      .limit(20)
      .select("providerName status createdAt contactMethod outcome");

    // Get user's transactions
    const transactions = await Transaction.find({ userId: user._id })
      .sort({ createdAt: -1 })
      .limit(20);

    res.json({
      success: true,
      data: {
        user: {
          ...user.toObject(),
          tokenBalance,
          walletAddress,
        },
        bookings,
        transactions,
      },
    });
  } catch (error) {
    console.error("Admin user detail error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching user details",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// POST /admin/users/:id/grant-tokens - Grant tokens to user
router.post(
  "/users/:id/grant-tokens",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { amount } = req.body;

      if (!amount || amount < 1) {
        res.status(400).json({
          success: false,
          message: "Amount must be at least 1",
        });
        return;
      }

      const user = await User.findById(req.params.id);
      if (!user) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      const walletAddress = getUserWalletAddress(user);
      const walletChain = getUserWalletChain(user);

      if (!walletAddress) {
        res.status(400).json({
          success: false,
          message: "User has no wallet",
        });
        return;
      }

      // Import and call the mint function
      const { mintTokens } = await import("../services/momaiToken");
      const result = await mintTokens(walletAddress, amount, walletChain);

      if (!result.success) {
        res.status(500).json({
          success: false,
          message: "Failed to mint tokens",
          error: result.error,
        });
        return;
      }

      // Record transaction
      const chainIdMap: Record<string, number> = {
        avalancheFuji: 43113,
        avalanche: 43114,
      };

      await Transaction.create({
        userId: user._id,
        walletAddress,
        type: "token_mint",
        tokenAmount: amount,
        txHash: result.txHash,
        chain: walletChain,
        chainId: chainIdMap[walletChain] || 43113,
        status: "confirmed",
        description: `Admin granted ${amount} MOMAI tokens`,
      });

      res.json({
        success: true,
        message: `Granted ${amount} MOMAI tokens to ${user.email || walletAddress}`,
        data: {
          txHash: result.txHash,
          amount,
          walletAddress,
        },
      });
    } catch (error) {
      console.error("Admin grant tokens error:", error);
      res.status(500).json({
        success: false,
        message: "Error granting tokens",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// PATCH /admin/users/:id/subscription - Update user subscription
router.patch(
  "/users/:id/subscription",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { tier, status } = req.body;

      const validTiers = ["free", "pro", "pro_plus"];
      const validStatuses = ["active", "cancelled", "expired", "past_due"];

      if (tier && !validTiers.includes(tier)) {
        res.status(400).json({
          success: false,
          message: `Invalid tier. Must be one of: ${validTiers.join(", ")}`,
        });
        return;
      }

      if (status && !validStatuses.includes(status)) {
        res.status(400).json({
          success: false,
          message: `Invalid status. Must be one of: ${validStatuses.join(", ")}`,
        });
        return;
      }

      const updateData: Record<string, unknown> = {};
      if (tier) updateData["subscription.tier"] = tier;
      if (status) updateData["subscription.status"] = status;

      const user = await User.findByIdAndUpdate(
        req.params.id,
        { $set: updateData },
        { new: true },
      ).select(
        "-password -generatedWallet.encryptedPrivateKey -generatedWallet.encryptedMnemonic",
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
        message: "Subscription updated",
        data: { user },
      });
    } catch (error) {
      console.error("Admin update subscription error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating subscription",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// GET /admin/bookings - Paginated booking requests
router.get("/bookings", async (req: Request, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = {};

    if (req.query.status) {
      filter.status = req.query.status;
    }
    if (req.query.contactMethod) {
      filter.contactMethod = req.query.contactMethod;
    }

    const bookings = await AppointmentRequest.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("user", "email firstName lastName walletAddress");

    const total = await AppointmentRequest.countDocuments(filter);

    res.json({
      success: true,
      data: {
        bookings,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error("Admin bookings error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching bookings",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// GET /admin/bookings/:id - Single booking with transcript
router.get(
  "/bookings/:id",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const booking = await AppointmentRequest.findById(req.params.id)
        .populate("user", "email firstName lastName walletAddress")
        .populate("provider", "name phone");

      if (!booking) {
        res.status(404).json({
          success: false,
          message: "Booking not found",
        });
        return;
      }

      res.json({
        success: true,
        data: { booking },
      });
    } catch (error) {
      console.error("Admin booking detail error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching booking details",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// GET /admin/transactions - Paginated transactions
router.get(
  "/transactions",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const skip = (page - 1) * limit;

      const filter: Record<string, unknown> = {};

      if (req.query.type) {
        filter.type = req.query.type;
      }
      if (req.query.status) {
        filter.status = req.query.status;
      }
      if (req.query.chain) {
        filter.chain = req.query.chain;
      }

      const transactions = await Transaction.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate("userId", "email firstName lastName");

      const total = await Transaction.countDocuments(filter);

      res.json({
        success: true,
        data: {
          transactions,
          pagination: {
            page,
            limit,
            total,
            pages: Math.ceil(total / limit),
          },
        },
      });
    } catch (error) {
      console.error("Admin transactions error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching transactions",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// GET /admin/config - Current config
router.get("/config", async (req: Request, res: Response): Promise<void> => {
  try {
    res.json({
      success: true,
      data: {
        testModePhone: config.testModePhone || null,
        nodeEnv: config.nodeEnv,
        hasRetellKey: !!config.retell.apiKey,
        hasRetellPhone: !!config.retell.phoneNumber,
        hasTwilioKey: !!config.twilio.accountSid,
      },
    });
  } catch (error) {
    console.error("Admin config error:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching config",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// PATCH /admin/config - Update config (runtime only - doesn't persist)
router.patch("/config", async (req: Request, res: Response): Promise<void> => {
  try {
    const { testModePhone } = req.body;

    // Update runtime config (note: this doesn't persist across restarts)
    if (testModePhone !== undefined) {
      // Validate phone format if provided
      if (
        testModePhone &&
        !/^\+?[1-9]\d{1,14}$/.test(testModePhone.replace(/[\s-]/g, ""))
      ) {
        res.status(400).json({
          success: false,
          message:
            "Invalid phone number format. Use E.164 format: +1XXXXXXXXXX",
        });
        return;
      }

      // Update the runtime config
      (config as { testModePhone: string | undefined }).testModePhone =
        testModePhone || undefined;
    }

    res.json({
      success: true,
      message: "Config updated (runtime only - will reset on server restart)",
      data: {
        testModePhone: config.testModePhone || null,
      },
    });
  } catch (error) {
    console.error("Admin update config error:", error);
    res.status(500).json({
      success: false,
      message: "Error updating config",
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

// ============================================
// PUSH NOTIFICATIONS
// ============================================

import {
  sendPushNotification,
  sendMulticastNotification,
} from "../services/notification";

// POST /admin/notifications/send - Send push notification to specific user(s)
router.post(
  "/notifications/send",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { title, body, userIds, data } = req.body;

      if (!title || !body) {
        res.status(400).json({
          success: false,
          message: "Title and body are required",
        });
        return;
      }

      if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
        res.status(400).json({
          success: false,
          message: "userIds array is required",
        });
        return;
      }

      // Get users and their device tokens
      const users = await User.find({ _id: { $in: userIds } }).select(
        "email deviceTokens",
      );

      if (users.length === 0) {
        res.status(404).json({
          success: false,
          message: "No users found",
        });
        return;
      }

      // Collect all device tokens
      const allTokens: Array<{ token: string; platform: "ios" | "android" }> = [];
      const userTokenMap: Record<string, string[]> = {};

      for (const user of users) {
        const deviceTokens = user.deviceTokens || [];
        if (deviceTokens.length > 0) {
          allTokens.push(...deviceTokens.map((dt) => ({ token: dt.token, platform: (dt.platform || "ios") as "ios" | "android" })));
          userTokenMap[user._id.toString()] = deviceTokens.map((dt) => dt.token);
        }
      }

      if (allTokens.length === 0) {
        res.status(400).json({
          success: false,
          message: "No device tokens found for selected users",
        });
        return;
      }

      // Send notifications
      const result = await sendMulticastNotification(
        allTokens,
        title,
        body,
        data || { type: "admin_notification" },
      );

      res.json({
        success: true,
        message: `Notification sent to ${result.successCount} device(s)`,
        data: {
          usersTargeted: users.length,
          tokensTargeted: allTokens.length,
          successCount: result.successCount,
          failureCount: result.failureCount,
          failedTokens: result.failedTokens,
        },
      });
    } catch (error) {
      console.error("Admin send notification error:", error);
      res.status(500).json({
        success: false,
        message: "Error sending notification",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// POST /admin/notifications/broadcast - Send push notification to all users
router.post(
  "/notifications/broadcast",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { title, body, data, filters } = req.body;

      if (!title || !body) {
        res.status(400).json({
          success: false,
          message: "Title and body are required",
        });
        return;
      }

      // Build filter query
      const query: Record<string, unknown> = {
        deviceTokens: { $exists: true, $ne: [] },
      };

      // Optional filters
      if (filters?.subscriptionTier) {
        query["subscription.tier"] = filters.subscriptionTier;
      }
      if (filters?.hasWallet !== undefined) {
        if (filters.hasWallet) {
          query.walletAddress = { $exists: true, $ne: null };
        }
      }

      // Get all users matching filters with device tokens
      const users = await User.find(query).select("email deviceTokens");

      if (users.length === 0) {
        res.status(400).json({
          success: false,
          message: "No users with device tokens found matching filters",
        });
        return;
      }

      // Collect all device tokens
      const allTokens: Array<{ token: string; platform: "ios" | "android" }> = [];
      for (const user of users) {
        const deviceTokens = user.deviceTokens || [];
        allTokens.push(...deviceTokens.map((dt) => ({ token: dt.token, platform: (dt.platform || "ios") as "ios" | "android" })));
      }

      // Send in batches of 500
      const batchSize = 500;
      let totalSuccess = 0;
      let totalFailure = 0;
      const allFailedTokens: string[] = [];

      for (let i = 0; i < allTokens.length; i += batchSize) {
        const batch = allTokens.slice(i, i + batchSize);
        const result = await sendMulticastNotification(
          batch,
          title,
          body,
          data || { type: "admin_broadcast" },
        );

        totalSuccess += result.successCount || 0;
        totalFailure += result.failureCount || 0;
        if (result.failedTokens) {
          allFailedTokens.push(...result.failedTokens);
        }
      }

      res.json({
        success: true,
        message: `Broadcast sent to ${totalSuccess} device(s)`,
        data: {
          usersTargeted: users.length,
          tokensTargeted: allTokens.length,
          successCount: totalSuccess,
          failureCount: totalFailure,
          failedTokensCount: allFailedTokens.length,
        },
      });
    } catch (error) {
      console.error("Admin broadcast notification error:", error);
      res.status(500).json({
        success: false,
        message: "Error broadcasting notification",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

// GET /admin/notifications/stats - Get notification stats
router.get(
  "/notifications/stats",
  async (req: Request, res: Response): Promise<void> => {
    try {
      // Count users with device tokens
      const usersWithTokens = await User.countDocuments({
        deviceTokens: { $exists: true, $ne: [] },
      });

      // Count total device tokens
      const users = await User.find({
        deviceTokens: { $exists: true, $ne: [] },
      }).select("deviceTokens subscription.tier");

      let totalTokens = 0;
      const byTier: Record<string, number> = {
        free: 0,
        pro: 0,
        pro_plus: 0,
      };

      for (const user of users) {
        const tokenCount = user.deviceTokens?.length || 0;
        totalTokens += tokenCount;

        const tier = user.subscription?.tier || "free";
        byTier[tier] = (byTier[tier] || 0) + 1;
      }

      res.json({
        success: true,
        data: {
          usersWithTokens,
          totalDeviceTokens: totalTokens,
          usersByTier: byTier,
        },
      });
    } catch (error) {
      console.error("Admin notification stats error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching notification stats",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);

export default router;

import mongoose, { Document, Schema } from "mongoose";

// Transaction types
export type TransactionType =
  | "nft_mint" // Minting NFT Season Pass
  | "token_mint" // Minting MOMAI tokens (by backend)
  | "token_spend" // Spending MOMAI token for a call
  | "token_receive" // Receiving tokens (promo, refund, etc.)
  | "gas_send" // Sending gas to user (promo)
  | "subscription_payment" // USDT/crypto payment for subscription
  | "call_pack_purchase"; // Purchasing call pack

// Transaction status
export type TransactionStatus =
  | "pending"
  | "confirmed"
  | "failed";

export interface ITransaction extends Document {
  userId: mongoose.Types.ObjectId;
  walletAddress: string;
  type: TransactionType;
  status: TransactionStatus;

  // Transaction details
  txHash?: string;
  chain: string;
  chainId: number;

  // Amount info
  amount?: string; // Amount in wei/smallest unit
  amountFormatted?: string; // Human-readable amount (e.g., "0.003 ETH")
  tokenSymbol?: string; // AVAX, MOMAI, USDT

  // NFT specific
  nftTokenId?: string;
  nftTier?: string; // pro, pro_plus
  nftDurationMonths?: number;

  // Token specific
  tokenAmount?: number; // For MOMAI tokens (whole number)
  reason?: string; // For token spend: "call", "cancel", etc.

  // Related entities
  bookingRequestId?: mongoose.Types.ObjectId;
  appointmentId?: mongoose.Types.ObjectId;

  // Metadata
  description?: string;
  metadata?: Record<string, any>;

  // Gas info
  gasUsed?: string;
  gasPrice?: string;
  gasCost?: string;

  // Error info (for failed transactions)
  errorMessage?: string;

  // Timestamps
  createdAt: Date;
  confirmedAt?: Date;
}

const TransactionSchema = new Schema<ITransaction>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    walletAddress: {
      type: String,
      required: true,
      lowercase: true,
      index: true,
    },
    type: {
      type: String,
      enum: [
        "nft_mint",
        "token_mint",
        "token_spend",
        "token_receive",
        "gas_send",
        "subscription_payment",
        "call_pack_purchase",
      ],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "confirmed", "failed"],
      default: "pending",
      index: true,
    },
    txHash: {
      type: String,
      lowercase: true,
      sparse: true,
      index: true,
    },
    chain: {
      type: String,
      required: true,
    },
    chainId: {
      type: Number,
      required: true,
    },
    amount: String,
    amountFormatted: String,
    tokenSymbol: String,
    nftTokenId: String,
    nftTier: String,
    nftDurationMonths: Number,
    tokenAmount: Number,
    reason: String,
    bookingRequestId: {
      type: Schema.Types.ObjectId,
      ref: "AppointmentRequest",
    },
    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: "Appointment",
    },
    description: String,
    metadata: Schema.Types.Mixed,
    gasUsed: String,
    gasPrice: String,
    gasCost: String,
    errorMessage: String,
    confirmedAt: Date,
  },
  {
    timestamps: true,
  }
);

// Compound indexes for common queries
TransactionSchema.index({ userId: 1, createdAt: -1 });
TransactionSchema.index({ userId: 1, type: 1, createdAt: -1 });
TransactionSchema.index({ walletAddress: 1, createdAt: -1 });

const Transaction = mongoose.model<ITransaction>("Transaction", TransactionSchema);

export default Transaction;

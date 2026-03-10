import mongoose, { Document, Schema } from "mongoose";

export interface ITokenSpend extends Document {
  userId: mongoose.Types.ObjectId;
  walletAddress: string;
  txHash: string;
  reason: "call" | "cancel" | "reschedule";
  amount: number;
  chain: string;
  chainId: number;
  tokenAddress: string;
  createdAt: Date;
  // Optional metadata
  appointmentRequestId?: mongoose.Types.ObjectId;
  providerId?: mongoose.Types.ObjectId;
  providerName?: string;
}

const TokenSpendSchema = new Schema<ITokenSpend>(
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
    txHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    reason: {
      type: String,
      enum: ["call", "cancel", "reschedule"],
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      default: 1,
    },
    chain: {
      type: String,
      required: true,
      default: "avalancheFuji",
    },
    chainId: {
      type: Number,
      required: true,
      default: 43113,
    },
    tokenAddress: {
      type: String,
      required: true,
      lowercase: true,
    },
    // Optional metadata
    appointmentRequestId: {
      type: Schema.Types.ObjectId,
      ref: "AppointmentRequest",
    },
    providerId: {
      type: Schema.Types.ObjectId,
      ref: "Provider",
    },
    providerName: {
      type: String,
    },
  },
  {
    timestamps: true,
  }
);

// Index for querying user's token history
TokenSpendSchema.index({ userId: 1, createdAt: -1 });

export default mongoose.model<ITokenSpend>("TokenSpend", TokenSpendSchema);

import mongoose, { Document, Schema, Model } from "mongoose";
import bcrypt from "bcryptjs";

// Helper to get the first day of next month
function getNextMonthReset(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
}

export interface IDeviceToken {
  token: string;
  platform: "ios" | "android";
  createdAt: Date;
}

export interface INotificationSettings {
  pushEnabled: boolean;
  emailEnabled: boolean;
  reminderTimes: number[];
  leaveVoicemail: boolean;
}

export interface IAddress {
  street?: string;
  city?: string;
  state?: string;
  zipCode?: string;
}

export interface IEmergencyContact {
  name?: string;
  phone?: string;
  relationship?: string;
}

export interface IInsurance {
  hasInsurance: boolean;
  provider?: string;
  policyNumber?: string;
  groupNumber?: string;
  subscriberName?: string;
  subscriberId?: string;
  effectiveDate?: Date;
  expirationDate?: Date;
}

export interface ITwoFactorAuth {
  enabled: boolean;
  secret?: string;
  backupCodes?: string[];
  verifiedAt?: Date;
}

export interface IPasswordReset {
  code?: string;
  expiresAt?: Date;
  attempts?: number;
  lastAttemptAt?: Date;
}

export type AIProvider = "openai" | "anthropic" | "google";

export interface IAISettings {
  provider: AIProvider;
  apiKey?: string; // Encrypted
  model?: string;
  // Provider-specific settings
}

export interface ITwilioSettings {
  accountSid?: string; // Encrypted
  authToken?: string; // Encrypted
  phoneNumber?: string;
}

// Wallet provider types
export type WalletProvider = "local" | "coinbase" | "external";

// Generated wallet for email users (backend-managed)
export interface IGeneratedWallet {
  provider: WalletProvider; // "local" = ethers.js, "coinbase" = CDP, "external" = user's own wallet
  address: string; // Public wallet address (0x...)
  encryptedPrivateKey?: string; // AES-256-CBC encrypted private key (only for local)
  encryptedMnemonic?: string; // AES-256-CBC encrypted mnemonic phrase (only for local)
  cdpWalletId?: string; // Coinbase CDP wallet ID (only for coinbase)
  cdpAddressId?: string; // Coinbase CDP address ID (only for coinbase)
  chain: string; // Chain for tokens (e.g., "avalancheFuji")
  createdAt: Date;
}

// Subscription Types
export type SubscriptionTier = "free" | "pro" | "pro_plus";
export type SubscriptionStatus =
  | "active"
  | "cancelled"
  | "expired"
  | "past_due";
export type PaymentProvider = "apple" | "crypto" | "none";

export interface ICallUsage {
  used: number;
  limit: number;
  bonusCalls: number; // From call packs
  resetDate: Date;
}

export interface ISubscription {
  tier: SubscriptionTier;
  status: SubscriptionStatus;
  paymentProvider: PaymentProvider;

  // RevenueCat (Apple IAP)
  revenueCatId?: string;
  appleOriginalTransactionId?: string;

  // Crypto
  walletAddress?: string;
  lastCryptoPaymentTx?: string;

  // NFT Season Pass
  nftTokenId?: string;
  nftMintTx?: string;
  nftChain?: string;

  // Subscription dates
  startDate?: Date;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  cancelledAt?: Date;

  // Usage tracking
  callUsage: ICallUsage;
}

// Subscription tier limits
export const SUBSCRIPTION_LIMITS = {
  free: { callsPerMonth: 0, canUsePlatformAI: false },
  pro: { callsPerMonth: 30, canUsePlatformAI: true },
  pro_plus: { callsPerMonth: 75, canUsePlatformAI: true },
} as const;

export interface IAISettingsFull {
  provider: AIProvider;
  apiKey?: string;
  model?: string;
  openaiModel?: string;
  anthropicModel?: string;
  googleModel?: string;
}

export type AuthMethod = "email" | "wallet";

// Trial email verification for wallet users
export interface ITrialEmailVerification {
  email?: string; // Email to verify for trial
  code?: string; // Hashed verification code
  codeExpiresAt?: Date;
  verified: boolean;
  verifiedAt?: Date;
}

// Passwordless email verification for unified auth
export interface IEmailVerification {
  code?: string; // SHA256 hashed verification code
  codeExpiresAt?: Date;
  attempts?: number; // Failed attempt count
  lastAttemptAt?: Date;
}

export interface IUser extends Document {
  // Primary identifier - either email or wallet address
  authMethod: AuthMethod;
  walletAddress?: string; // Primary wallet address (unique if set)

  // Email auth (optional if using wallet)
  email?: string;
  password?: string;

  // Trial email verification (for wallet users to access free trial)
  trialEmailVerification?: ITrialEmailVerification;

  // Passwordless email verification (for unified auth)
  emailVerification?: IEmailVerification;

  // User info
  firstName: string;
  lastName: string;
  phone?: string;
  dateOfBirth?: Date;
  address?: IAddress;
  emergencyContact?: IEmergencyContact;
  insurance?: IInsurance;
  deviceTokens: IDeviceToken[];
  notificationSettings: INotificationSettings;
  twoFactorAuth: ITwoFactorAuth;
  passwordReset?: IPasswordReset;
  aiSettings?: IAISettingsFull;
  twilioSettings?: ITwilioSettings;
  generatedWallet?: IGeneratedWallet; // Backend-managed wallet for email users
  freeTrialUsed: boolean;
  freeTokenGranted: boolean; // Has user received their 1 free MOMAI token
  freeCancellationsUsed: number; // Track free cancellations for trial users (max 5)
  subscriberCancellationsUsed: number; // Track cancellations for subscribers (max 30 per billing period)
  subscriberCancellationsResetDate?: Date; // When to reset subscriber cancellation count
  subscription: ISubscription;
  refreshToken?: string;
  passwordResetToken?: string;
  passwordResetExpires?: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  fullName: string;
  comparePassword(candidatePassword: string): Promise<boolean>;
}

interface IUserModel extends Model<IUser> {}

const userSchema = new Schema<IUser>(
  {
    // Auth method - determines primary identifier
    authMethod: {
      type: String,
      enum: ["email", "wallet"],
      default: "wallet",
    },
    // Primary wallet address (for wallet auth)
    walletAddress: {
      type: String,
      unique: true,
      sparse: true, // Allows multiple null values
      lowercase: true,
      trim: true,
      match: [/^0x[a-fA-F0-9]{40}$/, "Please enter a valid wallet address"],
    },
    // Email (optional for wallet users, required for email auth)
    email: {
      type: String,
      unique: true,
      sparse: true, // Allows multiple null values
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"],
    },
    // Password (only required for email auth)
    password: {
      type: String,
      minlength: [6, "Password must be at least 6 characters"],
      select: false,
    },
    // Trial email verification (for wallet users to access free trial)
    trialEmailVerification: {
      email: {
        type: String,
        lowercase: true,
        trim: true,
      },
      code: {
        type: String,
        select: false, // Don't return verification code
      },
      codeExpiresAt: Date,
      verified: {
        type: Boolean,
        default: false,
      },
      verifiedAt: Date,
    },
    // Passwordless email verification (for unified auth)
    emailVerification: {
      code: {
        type: String,
        select: false, // Don't return verification code
      },
      codeExpiresAt: Date,
      attempts: {
        type: Number,
        default: 0,
      },
      lastAttemptAt: Date,
    },
    firstName: {
      type: String,
      required: [true, "First name is required"],
      trim: true,
    },
    lastName: {
      type: String,
      required: [true, "Last name is required"],
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
    },
    dateOfBirth: {
      type: Date,
    },
    address: {
      street: { type: String, trim: true },
      city: { type: String, trim: true },
      state: { type: String, trim: true },
      zipCode: { type: String, trim: true },
    },
    emergencyContact: {
      name: { type: String, trim: true },
      phone: { type: String, trim: true },
      relationship: { type: String, trim: true },
    },
    insurance: {
      hasInsurance: { type: Boolean, default: false },
      provider: { type: String, trim: true },
      policyNumber: { type: String, trim: true },
      groupNumber: { type: String, trim: true },
      subscriberName: { type: String, trim: true },
      subscriberId: { type: String, trim: true },
      effectiveDate: { type: Date },
      expirationDate: { type: Date },
    },
    deviceTokens: [
      {
        token: String,
        platform: {
          type: String,
          enum: ["ios", "android"],
          default: "ios",
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    notificationSettings: {
      pushEnabled: {
        type: Boolean,
        default: true,
      },
      emailEnabled: {
        type: Boolean,
        default: true,
      },
      reminderTimes: {
        type: [Number],
        default: [60, 1440],
      },
      leaveVoicemail: {
        type: Boolean,
        default: false,
      },
    },
    twoFactorAuth: {
      enabled: {
        type: Boolean,
        default: false,
      },
      secret: {
        type: String,
        select: false,
      },
      backupCodes: {
        type: [String],
        select: false,
      },
      verifiedAt: Date,
    },
    passwordReset: {
      code: {
        type: String,
        select: false,
      },
      expiresAt: Date,
      attempts: {
        type: Number,
        default: 0,
      },
      lastAttemptAt: Date,
    },
    aiSettings: {
      provider: {
        type: String,
        enum: ["openai", "anthropic", "google"],
        default: "openai",
      },
      apiKey: {
        type: String,
        select: false, // Don't return API key by default
      },
      model: String,
      openaiModel: {
        type: String,
        default: "gpt-4-turbo-preview",
      },
      anthropicModel: {
        type: String,
        default: "claude-sonnet-4-20250514",
      },
      googleModel: {
        type: String,
        default: "gemini-pro",
      },
    },
    twilioSettings: {
      accountSid: {
        type: String,
        select: false, // Don't return by default
      },
      authToken: {
        type: String,
        select: false, // Don't return by default
      },
      phoneNumber: {
        type: String,
      },
    },
    generatedWallet: {
      provider: {
        type: String,
        enum: ["local", "coinbase", "external"],
        default: "local",
      },
      address: {
        type: String,
        lowercase: true,
        trim: true,
        index: true,
      },
      encryptedPrivateKey: {
        type: String,
        select: false, // Never return private key
      },
      encryptedMnemonic: {
        type: String,
        select: false, // Never return mnemonic
      },
      cdpWalletId: {
        type: String,
        select: false, // Don't expose CDP wallet ID
      },
      cdpAddressId: {
        type: String,
        select: false, // Don't expose CDP address ID
      },
      chain: {
        type: String,
        default: "avalancheFuji",
      },
      createdAt: {
        type: Date,
        default: Date.now,
      },
    },
    freeTrialUsed: {
      type: Boolean,
      default: false,
    },
    freeTokenGranted: {
      type: Boolean,
      default: false,
    },
    freeCancellationsUsed: {
      type: Number,
      default: 0,
    },
    subscriberCancellationsUsed: {
      type: Number,
      default: 0,
    },
    subscriberCancellationsResetDate: {
      type: Date,
    },
    subscription: {
      tier: {
        type: String,
        enum: ["free", "pro", "pro_plus"],
        default: "free",
      },
      status: {
        type: String,
        enum: ["active", "cancelled", "expired", "past_due"],
        default: "active",
      },
      paymentProvider: {
        type: String,
        enum: ["apple", "crypto", "none"],
        default: "none",
      },
      // RevenueCat (Apple IAP)
      revenueCatId: String,
      appleOriginalTransactionId: String,
      // Crypto
      walletAddress: String,
      lastCryptoPaymentTx: String,
      // NFT Season Pass
      nftTokenId: String,
      nftMintTx: String,
      nftChain: String,
      // Dates
      startDate: Date,
      currentPeriodStart: Date,
      currentPeriodEnd: Date,
      cancelledAt: Date,
      // Usage
      callUsage: {
        used: { type: Number, default: 0 },
        limit: { type: Number, default: 0 },
        bonusCalls: { type: Number, default: 0 },
        resetDate: { type: Date, default: () => getNextMonthReset() },
      },
    },
    refreshToken: {
      type: String,
      select: false,
    },
    passwordResetToken: String,
    passwordResetExpires: Date,
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
);

userSchema.pre("save", async function (next) {
  if (!this.isModified("password") || !this.password) return next();

  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

userSchema.methods.comparePassword = async function (
  candidatePassword: string,
): Promise<boolean> {
  return await bcrypt.compare(candidatePassword, this.password);
};

userSchema.virtual("fullName").get(function () {
  return `${this.firstName} ${this.lastName}`;
});

userSchema.set("toJSON", { virtuals: true });
userSchema.set("toObject", { virtuals: true });

const User: IUserModel = mongoose.model<IUser, IUserModel>("User", userSchema);

export default User;

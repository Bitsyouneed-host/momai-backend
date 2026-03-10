import crypto from "crypto";
import { ethers } from "ethers";
import { IUser, IGeneratedWallet, WalletProvider } from "../models/User";
import {
  createCDPWallet,
  isCDPConfigured,
  getCDPWallet,
} from "../services/coinbaseCDP";

// Use same encryption key as API keys
const ENCRYPTION_KEY =
  process.env.API_KEY_ENCRYPTION_SECRET ||
  "default-encryption-key-change-me-32c";
const IV_LENGTH = 16;

// Default chain for generated wallets (Avalanche Fuji for testnet)
const DEFAULT_CHAIN = process.env.DEFAULT_TOKEN_CHAIN || "avalancheFuji";

// Default wallet provider (can be overridden via env)
const DEFAULT_WALLET_PROVIDER: WalletProvider =
  (process.env.DEFAULT_WALLET_PROVIDER as WalletProvider) || "local";

/**
 * Encrypt a private key using AES-256-CBC
 */
export function encryptPrivateKey(privateKey: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(
    "aes-256-cbc",
    Buffer.from(ENCRYPTION_KEY.padEnd(32).slice(0, 32)),
    iv,
  );
  let encrypted = cipher.update(privateKey);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

/**
 * Decrypt a private key
 */
export function decryptPrivateKey(encryptedKey: string): string {
  const textParts = encryptedKey.split(":");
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

/**
 * Generate a local wallet with encrypted private key and mnemonic
 */
export function generateLocalWallet(): IGeneratedWallet {
  const wallet = ethers.Wallet.createRandom();

  // Store both private key and mnemonic phrase
  const mnemonic = wallet.mnemonic?.phrase;

  return {
    provider: "local",
    address: wallet.address.toLowerCase(),
    encryptedPrivateKey: encryptPrivateKey(wallet.privateKey),
    encryptedMnemonic: mnemonic ? encryptPrivateKey(mnemonic) : undefined,
    chain: DEFAULT_CHAIN,
    createdAt: new Date(),
  };
}

/**
 * Generate a Coinbase CDP embedded wallet
 */
export async function generateCoinbaseWallet(): Promise<IGeneratedWallet | null> {
  if (!isCDPConfigured()) {
    console.warn("CDP not configured, falling back to local wallet");
    return null;
  }

  const result = await createCDPWallet();

  if (!result.success || !result.wallet) {
    console.error("Failed to create CDP wallet:", result.error);
    return null;
  }

  return {
    provider: "coinbase",
    address: result.wallet.defaultAddress.toLowerCase(),
    cdpWalletId: result.wallet.id,
    cdpAddressId: result.wallet.defaultAddress,
    chain: result.wallet.networkId,
    createdAt: new Date(),
  };
}

/**
 * Generate a new wallet with specified or default provider
 * Falls back to local wallet if preferred provider fails
 */
export async function generateWallet(
  preferredProvider?: WalletProvider,
): Promise<IGeneratedWallet> {
  const provider = preferredProvider || DEFAULT_WALLET_PROVIDER;

  if (provider === "coinbase") {
    const cdpWallet = await generateCoinbaseWallet();
    if (cdpWallet) {
      return cdpWallet;
    }
    // Fall back to local if CDP fails
    console.log("Falling back to local wallet generation");
  }

  // Default: generate local wallet
  return generateLocalWallet();
}

/**
 * Synchronous version for backwards compatibility
 * Always generates local wallet
 */
export function generateWalletSync(): IGeneratedWallet {
  return generateLocalWallet();
}

/**
 * Get the wallet address for a user (generated or connected)
 * Priority: walletAddress > generatedWallet.address > subscription.walletAddress
 */
export function getUserWalletAddress(user: IUser): string | null {
  // Primary wallet address (for wallet auth users)
  if (user.walletAddress) {
    return user.walletAddress.toLowerCase();
  }

  // Generated wallet (for email auth users)
  if (user.generatedWallet?.address) {
    return user.generatedWallet.address.toLowerCase();
  }

  // Legacy: subscription wallet address
  if (user.subscription?.walletAddress) {
    return user.subscription.walletAddress.toLowerCase();
  }

  return null;
}

/**
 * Get the chain for a user's wallet
 */
export function getUserWalletChain(user: IUser): string {
  return user.generatedWallet?.chain || DEFAULT_CHAIN;
}

/**
 * Check if a user has a wallet (generated or connected)
 */
export function userHasWallet(user: IUser): boolean {
  return getUserWalletAddress(user) !== null;
}

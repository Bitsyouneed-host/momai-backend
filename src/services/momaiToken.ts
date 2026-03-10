import { ethers } from "ethers";

// MOMAI Token Contract ABI - only the functions we need
const TOKEN_ABI = [
  "function mint(address to, uint256 amount) external",
  "function deductToken(address from, string calldata reason) external",
  "function batchMint(address[] calldata recipients, uint256[] calldata amounts) external",
  "function balanceOf(address account) external view returns (uint256)",
  "function hasTokens(address user) external view returns (bool)",
  "function tokenBalance(address user) external view returns (uint256)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
  "function transfer(address to, uint256 amount) external returns (bool)",
  "function transferFrom(address from, address to, uint256 amount) external returns (bool)",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "event TokensMinted(address indexed to, uint256 amount)",
  "event TokensDeducted(address indexed from, uint256 amount, string reason)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
];

// MomAI Escrow Contract ABI
const ESCROW_ABI = [
  "function escrowToken(bytes32 bookingId, address user, uint256 amount) external",
  "function refundToUser(bytes32 bookingId) external",
  "function releaseToTreasury(bytes32 bookingId) external",
  "function getEscrow(bytes32 bookingId) external view returns (address user, uint256 amount, uint256 createdAt, bool isActive)",
  "function isEscrowActive(bytes32 bookingId) external view returns (bool)",
  "function totalEscrowed() external view returns (uint256)",
  "function treasuryWallet() external view returns (address)",
  "event TokenEscrowed(bytes32 indexed bookingId, address indexed user, uint256 amount)",
  "event TokenRefunded(bytes32 indexed bookingId, address indexed user, uint256 amount)",
  "event TokenReleased(bytes32 indexed bookingId, address indexed user, uint256 amount, address treasury)",
];

// Token amounts per tier (matching NFT tiers)
export const TOKENS_PER_TIER: Record<string, number> = {
  pro: 30,
  pro_plus: 75,
};

// Chain configuration for MOMAI token
interface TokenChainConfig {
  name: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
  isTestnet: boolean;
}

// Multi-chain configuration
const TOKEN_CHAIN_CONFIGS: Record<string, TokenChainConfig> = {
  avalancheFuji: {
    name: "Avalanche Fuji",
    chainId: 43113,
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    contractAddress: process.env.MOMAI_TOKEN_ADDRESS_AVALANCHE_FUJI || "",
    isTestnet: true,
  },
  avalanche: {
    name: "Avalanche",
    chainId: 43114,
    rpcUrl:
      process.env.AVALANCHE_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
    contractAddress: process.env.MOMAI_TOKEN_ADDRESS_AVALANCHE || "",
    isTestnet: false,
  },
};

// Private key for token minting operations (owner wallet)
const TOKEN_PRIVATE_KEY = process.env.NFT_MINTING_PRIVATE_KEY || "";

// Private key for escrow backend wallet (calls escrow contract functions)
const ESCROW_BACKEND_PRIVATE_KEY = process.env.ESCROW_BACKEND_PRIVATE_KEY || "";

// Default chain for token operations (Avalanche Fuji testnet)
const DEFAULT_TOKEN_CHAIN = "avalancheFuji";

// Backend wallet address (for checking approvals)
const BACKEND_WALLET =
  process.env.PAYMENT_WALLET_ADDRESS ||
  "0x147d2F9a1d73Be10AD79248CC93C351a45d62952";

// Escrow contract address - handles token escrow during bookings
const ESCROW_CONTRACT_ADDRESS = process.env.MOMAI_ESCROW_CONTRACT_ADDRESS || "";

// Treasury wallet - receives tokens from successful bookings
const TREASURY_WALLET = process.env.ESCROW_TREASURY_WALLET || "";

export type TokenChain = keyof typeof TOKEN_CHAIN_CONFIGS;

// Log configuration at startup
console.log(`[MomAI Token Service] ========== STARTUP CONFIG ==========`);
console.log(`[MomAI Token Service] DEFAULT_TOKEN_CHAIN: ${DEFAULT_TOKEN_CHAIN}`);
console.log(`[MomAI Token Service] NFT_MINTING_PRIVATE_KEY present: ${!!TOKEN_PRIVATE_KEY}`);
console.log(`[MomAI Token Service] ESCROW_BACKEND_PRIVATE_KEY present: ${!!ESCROW_BACKEND_PRIVATE_KEY}`);
console.log(`[MomAI Token Service] ESCROW_CONTRACT_ADDRESS: ${ESCROW_CONTRACT_ADDRESS || "NOT SET"}`);
console.log(`[MomAI Token Service] BACKEND_WALLET: ${BACKEND_WALLET}`);
console.log(`[MomAI Token Service] Chain configs:`);
for (const [chain, config] of Object.entries(TOKEN_CHAIN_CONFIGS)) {
  console.log(`  - ${chain}: contractAddress=${config.contractAddress || "NOT SET"}, rpcUrl=${config.rpcUrl}`);
}
console.log(`[MomAI Token Service] ========== END STARTUP CONFIG ==========`);

// Interface for token operation results
export interface TokenResult {
  success: boolean;
  txHash?: string;
  error?: string;
  code?:
    | "OUT_OF_GAS"
    | "INSUFFICIENT_TOKENS"
    | "NEEDS_APPROVAL"
    | "NO_ACTIVE_ESCROW"
    | "UNKNOWN";
}

/**
 * Check if an error is related to insufficient gas/funds
 */
function isOutOfGasError(error: unknown): boolean {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      msg.includes("insufficient funds") ||
      msg.includes("insufficient balance") ||
      msg.includes("gas required exceeds") ||
      msg.includes("out of gas") ||
      msg.includes("intrinsic gas too low") ||
      msg.includes("sender doesn't have enough funds") ||
      msg.includes("cannot estimate gas")
    );
  }
  return false;
}

/**
 * Check if token operations are configured for a chain
 */
export function isTokenConfigured(chain?: TokenChain): boolean {
  console.log(`[isTokenConfigured] Checking chain: ${chain || "default"}`);
  console.log(`[isTokenConfigured] TOKEN_PRIVATE_KEY present: ${!!TOKEN_PRIVATE_KEY}`);

  if (!TOKEN_PRIVATE_KEY) {
    console.log(`[isTokenConfigured] Returning false - no private key`);
    return false;
  }

  if (chain) {
    const config = TOKEN_CHAIN_CONFIGS[chain];
    console.log(`[isTokenConfigured] Chain ${chain} config:`, {
      name: config?.name,
      chainId: config?.chainId,
      rpcUrl: config?.rpcUrl,
      contractAddress: config?.contractAddress ? `${config.contractAddress.substring(0, 10)}...` : "NOT SET",
    });
    const result = !!config?.contractAddress;
    console.log(`[isTokenConfigured] Returning ${result} for chain ${chain}`);
    return result;
  }

  // Check if any chain is configured
  const result = Object.values(TOKEN_CHAIN_CONFIGS).some((c) => !!c.contractAddress);
  console.log(`[isTokenConfigured] Any chain configured: ${result}`);
  return result;
}

/**
 * Get configured token chain (prefers testnet in dev)
 */
export function getTokenChain(): TokenChain {
  console.log(`[getTokenChain] DEFAULT_TOKEN_CHAIN: ${DEFAULT_TOKEN_CHAIN}`);

  // First try the default chain
  if (isTokenConfigured(DEFAULT_TOKEN_CHAIN as TokenChain)) {
    console.log(`[getTokenChain] Returning default chain: ${DEFAULT_TOKEN_CHAIN}`);
    return DEFAULT_TOKEN_CHAIN as TokenChain;
  }

  // Find first configured chain
  for (const [chain, config] of Object.entries(TOKEN_CHAIN_CONFIGS)) {
    if (config.contractAddress) {
      console.log(`[getTokenChain] Found configured chain: ${chain}`);
      return chain as TokenChain;
    }
  }

  console.error(`[getTokenChain] No MOMAI token chain configured!`);
  throw new Error("No MOMAI token chain configured");
}

/**
 * Get a provider for the token chain
 */
function getProvider(chain: TokenChain): ethers.JsonRpcProvider {
  const config = TOKEN_CHAIN_CONFIGS[chain];
  return new ethers.JsonRpcProvider(config.rpcUrl);
}

/**
 * Get wallet instance for token minting operations (owner wallet)
 */
function getTokenWallet(chain: TokenChain): ethers.Wallet {
  if (!TOKEN_PRIVATE_KEY) {
    throw new Error("TOKEN_PRIVATE_KEY not configured");
  }
  const provider = getProvider(chain);
  return new ethers.Wallet(TOKEN_PRIVATE_KEY, provider);
}

/**
 * Get wallet instance for escrow backend operations
 */
function getEscrowBackendWallet(chain: TokenChain): ethers.Wallet {
  if (!ESCROW_BACKEND_PRIVATE_KEY) {
    throw new Error("ESCROW_BACKEND_PRIVATE_KEY not configured");
  }
  const provider = getProvider(chain);
  return new ethers.Wallet(ESCROW_BACKEND_PRIVATE_KEY, provider);
}

/**
 * Check if escrow contract is configured
 */
export function isEscrowConfigured(): boolean {
  const hasKey = !!ESCROW_BACKEND_PRIVATE_KEY;
  const hasAddress = !!ESCROW_CONTRACT_ADDRESS;
  console.log(`[isEscrowConfigured] ESCROW_BACKEND_PRIVATE_KEY present: ${hasKey}`);
  console.log(`[isEscrowConfigured] ESCROW_CONTRACT_ADDRESS: ${ESCROW_CONTRACT_ADDRESS || "NOT SET"}`);
  console.log(`[isEscrowConfigured] Result: ${hasKey && hasAddress}`);
  return hasKey && hasAddress;
}

/**
 * Get escrow backend wallet address (the wallet that needs gas to call escrow contract)
 */
export function getEscrowBackendWalletAddress(): string | null {
  if (!ESCROW_BACKEND_PRIVATE_KEY) {
    return null;
  }
  try {
    const wallet = new ethers.Wallet(ESCROW_BACKEND_PRIVATE_KEY);
    return wallet.address;
  } catch {
    return null;
  }
}

/**
 * Get escrow contract address
 */
export function getEscrowContractAddress(): string {
  return ESCROW_CONTRACT_ADDRESS;
}

/**
 * Get read-only contract instance
 */
function getReadOnlyContract(chain: TokenChain): ethers.Contract {
  const config = TOKEN_CHAIN_CONFIGS[chain];
  console.log(`[getReadOnlyContract] Getting contract for chain: ${chain}`);
  console.log(`[getReadOnlyContract] RPC URL: ${config?.rpcUrl}`);
  console.log(`[getReadOnlyContract] Contract address: ${config?.contractAddress || "NOT SET"}`);
  if (!config.contractAddress) {
    throw new Error(`MOMAI token not configured for ${chain}`);
  }
  const provider = getProvider(chain);
  return new ethers.Contract(config.contractAddress, TOKEN_ABI, provider);
}

/**
 * Get contract instance with signer for minting operations (owner wallet)
 */
function getTokenContract(chain: TokenChain): ethers.Contract {
  const config = TOKEN_CHAIN_CONFIGS[chain];
  if (!config.contractAddress) {
    throw new Error(`MOMAI token not configured for ${chain}`);
  }
  const wallet = getTokenWallet(chain);
  return new ethers.Contract(config.contractAddress, TOKEN_ABI, wallet);
}

/**
 * Get escrow contract instance with backend wallet signer
 */
function getEscrowContractWithSigner(chain: TokenChain): ethers.Contract {
  if (!ESCROW_CONTRACT_ADDRESS) {
    throw new Error("MOMAI_ESCROW_CONTRACT_ADDRESS not configured");
  }
  const wallet = getEscrowBackendWallet(chain);
  return new ethers.Contract(ESCROW_CONTRACT_ADDRESS, ESCROW_ABI, wallet);
}

/**
 * Get read-only escrow contract instance
 */
function getReadOnlyEscrowContract(chain: TokenChain): ethers.Contract {
  if (!ESCROW_CONTRACT_ADDRESS) {
    throw new Error("MOMAI_ESCROW_CONTRACT_ADDRESS not configured");
  }
  const provider = getProvider(chain);
  return new ethers.Contract(ESCROW_CONTRACT_ADDRESS, ESCROW_ABI, provider);
}

/**
 * Mint MOMAI tokens to a user after NFT purchase
 * @param toAddress User wallet address
 * @param amount Number of tokens to mint (30 for Pro, 75 for Pro+)
 * @param chain Optional chain (defaults to configured chain)
 */
export async function mintTokens(
  toAddress: string,
  amount: number,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!isTokenConfigured(tokenChain)) {
    console.warn(`MOMAI token not configured for ${tokenChain}, skipping mint`);
    return { success: false, error: "Token not configured" };
  }

  try {
    const contract = getTokenContract(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    console.log(
      `Minting ${amount} MOMAI tokens to ${toAddress} on ${config.name}`,
    );

    // Estimate gas
    const gasEstimate = await contract.mint.estimateGas(toAddress, amount);
    const gasLimit = (gasEstimate * 120n) / 100n;

    // Send mint transaction
    const tx = await contract.mint(toAddress, amount, { gasLimit });
    console.log(`Token mint transaction sent: ${tx.hash}`);

    // Wait for confirmation
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Minted ${amount} MOMAI tokens to ${toAddress}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to mint MOMAI tokens:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Minting failed",
    };
  }
}

/**
 * Deduct 1 MOMAI token from user for an action
 * Requires user to have approved the backend wallet
 * @param fromAddress User wallet address
 * @param reason Reason for deduction (call, cancel, reschedule)
 * @param chain Optional chain
 */
export async function deductToken(
  fromAddress: string,
  reason: "call" | "cancel" | "reschedule",
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!isTokenConfigured(tokenChain)) {
    return { success: false, error: "Token not configured" };
  }

  try {
    const contract = getTokenContract(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    // Check if user has tokens
    const hasTokens = await contract.hasTokens(fromAddress);
    if (!hasTokens) {
      return { success: false, error: "Insufficient token balance" };
    }

    console.log(
      `Deducting 1 MOMAI token from ${fromAddress} for ${reason} on ${config.name}`,
    );

    // Estimate gas
    const gasEstimate = await contract.deductToken.estimateGas(
      fromAddress,
      reason,
    );
    const gasLimit = (gasEstimate * 120n) / 100n;

    // Send deduct transaction
    const tx = await contract.deductToken(fromAddress, reason, { gasLimit });
    console.log(`Token deduct transaction sent: ${tx.hash}`);

    // Wait for confirmation
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Deducted 1 MOMAI token from ${fromAddress} for ${reason}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to deduct MOMAI token:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Deduction failed",
    };
  }
}

/**
 * Get user's MOMAI token balance (as whole number)
 * @param userAddress User wallet address
 * @param chain Optional chain
 */
export async function getTokenBalance(
  userAddress: string,
  chain?: TokenChain,
): Promise<number> {
  console.log(`[getTokenBalance] ========== START ==========`);
  console.log(`[getTokenBalance] User address: ${userAddress}`);
  console.log(`[getTokenBalance] Requested chain: ${chain || "not specified"}`);

  const tokenChain = chain || getTokenChain();
  console.log(`[getTokenBalance] Resolved chain: ${tokenChain}`);

  const config = TOKEN_CHAIN_CONFIGS[tokenChain];
  console.log(`[getTokenBalance] Chain config:`, {
    name: config?.name,
    chainId: config?.chainId,
    rpcUrl: config?.rpcUrl,
    contractAddress: config?.contractAddress || "NOT SET",
  });

  if (!isTokenConfigured(tokenChain)) {
    console.log(`[getTokenBalance] Token not configured for ${tokenChain}, returning 0`);
    return 0;
  }

  try {
    console.log(`[getTokenBalance] Getting read-only contract...`);
    const contract = getReadOnlyContract(tokenChain);
    console.log(`[getTokenBalance] Contract address: ${config.contractAddress}`);
    console.log(`[getTokenBalance] Calling tokenBalance(${userAddress})...`);
    const balance = await contract.tokenBalance(userAddress);
    console.log(`[getTokenBalance] Raw balance result: ${balance}`);
    const numBalance = Number(balance);
    console.log(`[getTokenBalance] Returning balance: ${numBalance}`);
    console.log(`[getTokenBalance] ========== END ==========`);
    return numBalance;
  } catch (error) {
    console.error(`[getTokenBalance] FAILED to get MOMAI token balance:`, error);
    console.log(`[getTokenBalance] ========== END (ERROR) ==========`);
    return 0;
  }
}

/**
 * Check if user has at least 1 token
 * @param userAddress User wallet address
 * @param chain Optional chain
 */
export async function hasTokens(
  userAddress: string,
  chain?: TokenChain,
): Promise<boolean> {
  console.log(`[hasTokens] Checking tokens for ${userAddress} on chain: ${chain || "default"}`);
  const tokenChain = chain || getTokenChain();
  console.log(`[hasTokens] Resolved chain: ${tokenChain}`);

  if (!isTokenConfigured(tokenChain)) {
    console.log(`[hasTokens] Token not configured for ${tokenChain}, returning false`);
    return false;
  }

  try {
    const contract = getReadOnlyContract(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];
    console.log(`[hasTokens] Calling hasTokens on contract ${config.contractAddress}`);
    const result = await contract.hasTokens(userAddress);
    console.log(`[hasTokens] Result: ${result}`);
    return result;
  } catch (error) {
    console.error(`[hasTokens] FAILED to check MOMAI tokens:`, error);
    return false;
  }
}

/**
 * Check if user has approved the backend wallet to spend tokens
 * @param userAddress User wallet address
 * @param chain Optional chain
 */
export async function hasApproval(
  userAddress: string,
  chain?: TokenChain,
): Promise<boolean> {
  const tokenChain = chain || getTokenChain();

  if (!isTokenConfigured(tokenChain)) {
    return false;
  }

  try {
    const contract = getReadOnlyContract(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    // Check allowance for the contract address (owner can deduct directly)
    // The deductToken function is owner-only, so no approval needed
    // But we keep this for future use if we want user approval model
    const allowance = await contract.allowance(
      userAddress,
      config.contractAddress,
    );
    return allowance > 0n;
  } catch (error) {
    console.error(`Failed to check MOMAI approval:`, error);
    return false;
  }
}

/**
 * Get token contract address for a chain
 */
export function getTokenContractAddress(chain?: TokenChain): string | null {
  const tokenChain = chain || getTokenChain();
  return TOKEN_CHAIN_CONFIGS[tokenChain]?.contractAddress || null;
}

/**
 * Get RPC URL for a chain
 */
export function getRpcUrl(chain?: TokenChain): string {
  const tokenChain = chain || getTokenChain();
  return TOKEN_CHAIN_CONFIGS[tokenChain]?.rpcUrl || TOKEN_CHAIN_CONFIGS.avalancheFuji.rpcUrl;
}

/**
 * Get chain ID for a chain
 */
export function getChainId(chain?: TokenChain): number {
  const tokenChain = chain || getTokenChain();
  return TOKEN_CHAIN_CONFIGS[tokenChain]?.chainId || 43113; // Default to Avalanche Fuji
}

/**
 * Get token info for API responses
 */
export function getTokenInfo(chain?: TokenChain): {
  address: string | null;
  chain: string;
  chainId: number;
  symbol: string;
  name: string;
} | null {
  try {
    const tokenChain = chain || getTokenChain();
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    if (!config?.contractAddress) {
      return null;
    }

    return {
      address: config.contractAddress,
      chain: tokenChain,
      chainId: config.chainId,
      symbol: "MOMAI",
      name: "MOM AI Token",
    };
  } catch {
    return null;
  }
}

// ==================== ESCROW CONTRACT SYSTEM: Hold tokens during booking ====================

/**
 * Convert a MongoDB ObjectId string to bytes32 for the escrow contract
 */
function bookingIdToBytes32(bookingId: string): string {
  // Pad the booking ID to 32 bytes (64 hex chars)
  const hex = Buffer.from(bookingId, "utf8").toString("hex");
  return "0x" + hex.padEnd(64, "0");
}

/**
 * Escrow 1 MOMAI token from user via escrow contract
 * User must have approved the escrow contract to spend their tokens
 * @param fromAddress User wallet address
 * @param bookingRequestId Booking request ID for tracking
 * @param chain Optional chain
 */
export async function escrowTokenForBooking(
  fromAddress: string,
  bookingRequestId: string,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!isTokenConfigured(tokenChain)) {
    return { success: false, error: "Token not configured" };
  }

  if (!isEscrowConfigured()) {
    return { success: false, error: "Escrow contract not configured" };
  }

  try {
    const tokenContract = getReadOnlyContract(tokenChain);
    const escrowContract = getEscrowContractWithSigner(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    // Check if user has tokens
    const userHasTokens = await tokenContract.hasTokens(fromAddress);
    if (!userHasTokens) {
      return {
        success: false,
        error: "Insufficient token balance",
        code: "INSUFFICIENT_TOKENS",
      };
    }

    // Check if user has approved the escrow contract
    const decimals = await tokenContract.decimals();
    const oneToken = BigInt(10) ** BigInt(decimals);
    const allowance = await tokenContract.allowance(
      fromAddress,
      ESCROW_CONTRACT_ADDRESS,
    );
    if (allowance < oneToken) {
      const result: TokenResult & { needsApproval?: boolean; escrowContractAddress?: string } = {
        success: false,
        error: "User has not approved escrow contract. Please approve first.",
        code: "NEEDS_APPROVAL",
      };
      result.needsApproval = true;
      result.escrowContractAddress = ESCROW_CONTRACT_ADDRESS;
      return result;
    }

    const bookingIdBytes = bookingIdToBytes32(bookingRequestId);

    console.log(
      `Escrowing 1 MOMAI token from ${fromAddress} for booking ${bookingRequestId} on ${config.name}`,
    );

    // Call escrow contract to transfer token from user to escrow
    const gasEstimate = await escrowContract.escrowToken.estimateGas(
      bookingIdBytes,
      fromAddress,
      oneToken,
    );
    const gasLimit = (gasEstimate * 120n) / 100n;

    const tx = await escrowContract.escrowToken(
      bookingIdBytes,
      fromAddress,
      oneToken,
      { gasLimit },
    );
    console.log(`Token escrow transaction sent: ${tx.hash}`);

    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Escrowed 1 MOMAI token from ${fromAddress} for booking ${bookingRequestId}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to escrow MOMAI token:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Escrow failed",
    };
  }
}

/**
 * Refund escrowed token back to user when booking fails
 * @param toAddress User wallet address (not used, kept for compatibility - refund goes to original escrower)
 * @param bookingRequestId Booking request ID for tracking
 * @param chain Optional chain
 */
export async function refundTokenForBooking(
  toAddress: string,
  bookingRequestId: string,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!isEscrowConfigured()) {
    return { success: false, error: "Escrow contract not configured" };
  }

  try {
    const escrowContract = getEscrowContractWithSigner(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];
    const bookingIdBytes = bookingIdToBytes32(bookingRequestId);

    // Check if escrow is active
    const isActive = await escrowContract.isEscrowActive(bookingIdBytes);
    if (!isActive) {
      console.log(`No active escrow found for booking ${bookingRequestId}`);
      return { success: false, error: "No active escrow found" };
    }

    console.log(
      `Refunding escrowed token for failed booking ${bookingRequestId} on ${config.name}`,
    );

    // Call escrow contract to refund token back to user
    const gasEstimate =
      await escrowContract.refundToUser.estimateGas(bookingIdBytes);
    const gasLimit = (gasEstimate * 120n) / 100n;

    const tx = await escrowContract.refundToUser(bookingIdBytes, { gasLimit });
    console.log(`Token refund transaction sent: ${tx.hash}`);

    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Refunded escrowed token for booking ${bookingRequestId}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to refund MOMAI token:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Refund failed",
    };
  }
}

/**
 * Release escrowed token to treasury on successful booking
 * @param bookingRequestId Booking request ID
 * @param chain Optional chain
 */
export async function releaseTokenToTreasury(
  bookingRequestId: string,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!isEscrowConfigured()) {
    return { success: false, error: "Escrow contract not configured" };
  }

  try {
    const escrowContract = getEscrowContractWithSigner(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];
    const bookingIdBytes = bookingIdToBytes32(bookingRequestId);

    // Check if escrow is active
    const isActive = await escrowContract.isEscrowActive(bookingIdBytes);
    if (!isActive) {
      console.log(`No active escrow found for booking ${bookingRequestId}`);
      return { success: false, error: "No active escrow found" };
    }

    console.log(
      `Releasing escrowed token to treasury for successful booking ${bookingRequestId} on ${config.name}`,
    );

    // Call escrow contract to release token to treasury
    const gasEstimate =
      await escrowContract.releaseToTreasury.estimateGas(bookingIdBytes);
    const gasLimit = (gasEstimate * 120n) / 100n;

    const tx = await escrowContract.releaseToTreasury(bookingIdBytes, {
      gasLimit,
    });
    console.log(`Token release transaction sent: ${tx.hash}`);

    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Released escrowed token to treasury for booking ${bookingRequestId}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to release token to treasury:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Release failed",
    };
  }
}

// ==================== LAUNCH PROMO: First 100 users get 10 tokens + gas ====================

// Launch promo settings
const LAUNCH_PROMO_TOKENS = 10; // 10 MOMAI tokens for first users
const LAUNCH_PROMO_GAS_AMOUNT = "0.05"; // 0.05 AVAX (~$1.50) for gas on Avalanche
const LAUNCH_PROMO_MAX_USERS = 100; // First 100 users only
const LAUNCH_PROMO_USDT_AMOUNT = "29"; // 29 USDT.BMW for beta testing

// USDT/MockUSDT contract addresses per chain
const USDT_ADDRESSES: Record<string, string> = {
  avalancheFuji: "0xb64808c1Aaf5374794aE91C7C6331f48367fec32", // MockUSDT on Fuji testnet
  avalanche: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7", // Real USDT on mainnet
};

// Standard ERC20 ABI for USDT transfers
const ERC20_ABI = [
  "function transfer(address to, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
];

/**
 * Send native gas token (AVAX) to a user
 * @param toAddress User wallet address
 * @param amount Amount of native token to send (e.g., "0.05" AVAX)
 * @param chain Optional chain
 */
export async function sendGas(
  toAddress: string,
  amount: string = LAUNCH_PROMO_GAS_AMOUNT,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!TOKEN_PRIVATE_KEY) {
    console.warn("TOKEN_PRIVATE_KEY not configured, skipping gas send");
    return { success: false, error: "Not configured" };
  }

  try {
    const wallet = getTokenWallet(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    const nativeSymbol =
      config.chainId === 43113 || config.chainId === 43114 ? "AVAX" : "ETH";
    console.log(
      `Sending ${amount} ${nativeSymbol} gas to ${toAddress} on ${config.name}`,
    );

    const tx = await wallet.sendTransaction({
      to: toAddress,
      value: ethers.parseEther(amount),
    });

    console.log(`Gas send transaction sent: ${tx.hash}`);

    // Wait for confirmation
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Sent ${amount} ${nativeSymbol} gas to ${toAddress}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to send gas:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Gas send failed",
    };
  }
}

/**
 * Send USDT (MockUSDT on testnet) to a user from the backend wallet
 * @param toAddress User wallet address
 * @param amount Amount of USDT to send (e.g., "29")
 * @param chain Optional chain
 */
export async function sendUSDT(
  toAddress: string,
  amount: string = LAUNCH_PROMO_USDT_AMOUNT,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  if (!TOKEN_PRIVATE_KEY) {
    console.warn("TOKEN_PRIVATE_KEY not configured, skipping USDT send");
    return { success: false, error: "Not configured" };
  }

  const usdtAddress = USDT_ADDRESSES[tokenChain];
  if (!usdtAddress) {
    console.warn(`No USDT address configured for ${tokenChain}`);
    return { success: false, error: "USDT not configured for chain" };
  }

  try {
    const wallet = getTokenWallet(tokenChain);
    const config = TOKEN_CHAIN_CONFIGS[tokenChain];

    const usdtContract = new ethers.Contract(usdtAddress, ERC20_ABI, wallet);

    // Get decimals (USDT typically uses 6)
    const decimals = await usdtContract.decimals();
    const amountWei = ethers.parseUnits(amount, decimals);

    // Check backend wallet balance
    const balance = await usdtContract.balanceOf(wallet.address);
    if (balance < amountWei) {
      console.warn(`Backend wallet USDT balance too low: ${balance} < ${amountWei}`);
      return { success: false, error: "Insufficient USDT balance in backend wallet" };
    }

    console.log(
      `Sending ${amount} USDT to ${toAddress} on ${config.name} (contract: ${usdtAddress})`,
    );

    // Estimate gas
    const gasEstimate = await usdtContract.transfer.estimateGas(toAddress, amountWei);
    const gasLimit = (gasEstimate * 120n) / 100n;

    // Send USDT
    const tx = await usdtContract.transfer(toAddress, amountWei, { gasLimit });
    console.log(`USDT transfer transaction sent: ${tx.hash}`);

    // Wait for confirmation
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Sent ${amount} USDT to ${toAddress}, txHash: ${tx.hash}`,
    );

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`Failed to send USDT:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "USDT send failed",
    };
  }
}

/**
 * Grant launch promo to user: 10 MOMAI tokens + gas + 29 USDT for beta testing
 * Only for first 100 users
 * @param toAddress User wallet address
 * @param promoUsersCount Current count of users who received promo
 */
export async function grantLaunchPromo(
  toAddress: string,
  promoUsersCount: number,
): Promise<{
  success: boolean;
  tokensGranted?: number;
  gasSent?: string;
  usdtSent?: string;
  tokenTxHash?: string;
  gasTxHash?: string;
  usdtTxHash?: string;
  error?: string;
}> {
  // Check if promo is still available
  if (promoUsersCount >= LAUNCH_PROMO_MAX_USERS) {
    console.log(
      `Launch promo limit reached (${LAUNCH_PROMO_MAX_USERS}), skipping for ${toAddress}`,
    );
    return { success: false, error: "Promo limit reached" };
  }

  const chain = getTokenChain();

  if (!isTokenConfigured(chain)) {
    return { success: false, error: "Token not configured" };
  }

  console.log(
    `Granting launch promo to ${toAddress} (user #${promoUsersCount + 1} of ${LAUNCH_PROMO_MAX_USERS})`,
  );

  // Mint 10 MOMAI tokens
  const tokenResult = await mintTokens(toAddress, LAUNCH_PROMO_TOKENS, chain);

  if (!tokenResult.success) {
    return { success: false, error: `Token mint failed: ${tokenResult.error}` };
  }

  // Send gas (AVAX)
  const gasResult = await sendGas(toAddress, LAUNCH_PROMO_GAS_AMOUNT, chain);

  if (!gasResult.success) {
    console.warn(`Gas send failed for ${toAddress}, but tokens were minted`);
  }

  // Send 29 USDT for beta testing
  const usdtResult = await sendUSDT(toAddress, LAUNCH_PROMO_USDT_AMOUNT, chain);

  if (!usdtResult.success) {
    console.warn(`USDT send failed for ${toAddress}: ${usdtResult.error}`);
  }

  return {
    success: true,
    tokensGranted: LAUNCH_PROMO_TOKENS,
    gasSent: gasResult.success ? LAUNCH_PROMO_GAS_AMOUNT : undefined,
    usdtSent: usdtResult.success ? LAUNCH_PROMO_USDT_AMOUNT : undefined,
    tokenTxHash: tokenResult.txHash,
    gasTxHash: gasResult.txHash,
    usdtTxHash: usdtResult.txHash,
  };
}

/**
 * Get launch promo config for API
 */
export function getLaunchPromoConfig(): {
  tokens: number;
  gasAmount: string;
  gasSymbol: string;
  maxUsers: number;
} {
  const chain = getTokenChain();
  const config = TOKEN_CHAIN_CONFIGS[chain];
  const isAvax = config?.chainId === 43113 || config?.chainId === 43114;

  return {
    tokens: LAUNCH_PROMO_TOKENS,
    gasAmount: LAUNCH_PROMO_GAS_AMOUNT,
    gasSymbol: isAvax ? "AVAX" : "ETH",
    maxUsers: LAUNCH_PROMO_MAX_USERS,
  };
}

// ==================== AUTO-APPROVE FOR EMAIL USERS ====================

/**
 * Auto-approve escrow contract for email users with generated wallets.
 * Called after email verification to pre-approve so users don't have to manually approve later.
 *
 * @param walletAddress User's wallet address
 * @param encryptedPrivateKey Encrypted private key from user's generatedWallet
 * @param chain Optional chain
 */
export async function autoApproveEscrowForEmailUser(
  walletAddress: string,
  encryptedPrivateKey: string,
  chain?: TokenChain,
): Promise<TokenResult> {
  const tokenChain = chain || getTokenChain();

  console.log(`[Auto-Approve] Starting for wallet ${walletAddress} on ${tokenChain}`);

  if (!isTokenConfigured(tokenChain)) {
    console.log(`[Auto-Approve] Token not configured for ${tokenChain}`);
    return { success: false, error: "Token not configured" };
  }

  if (!isEscrowConfigured()) {
    console.log(`[Auto-Approve] Escrow not configured`);
    return { success: false, error: "Escrow contract not configured" };
  }

  const escrowAddress = getEscrowContractAddress();
  const tokenAddress = getTokenContractAddress(tokenChain);

  if (!escrowAddress || !tokenAddress) {
    console.log(`[Auto-Approve] Contract addresses missing`);
    return { success: false, error: "Contract addresses not configured" };
  }

  try {
    // Import wallet utility to decrypt private key
    const { decryptPrivateKey } = await import("../utils/wallet");

    // Decrypt the user's private key
    const privateKey = decryptPrivateKey(encryptedPrivateKey);

    // Get RPC URL for chain
    const rpcUrl = getRpcUrl(tokenChain);

    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const wallet = new ethers.Wallet(privateKey, provider);

    // First check if already approved
    const tokenContractRead = new ethers.Contract(
      tokenAddress,
      ["function allowance(address owner, address spender) external view returns (uint256)", "function decimals() external view returns (uint8)"],
      provider,
    );

    const decimals = await tokenContractRead.decimals();
    const oneToken = BigInt(10) ** BigInt(decimals);
    const currentAllowance = await tokenContractRead.allowance(walletAddress, escrowAddress);

    if (currentAllowance >= oneToken) {
      console.log(`[Auto-Approve] User ${walletAddress} already approved (allowance: ${currentAllowance})`);
      return { success: true };
    }

    // ERC20 approve ABI
    const approveABI = [
      "function approve(address spender, uint256 amount) external returns (bool)",
    ];

    const tokenContract = new ethers.Contract(tokenAddress, approveABI, wallet);

    // Approve 1000 tokens max
    const approvalAmount = BigInt(1000) * BigInt(10) ** BigInt(decimals);

    console.log(`[Auto-Approve] Approving escrow ${escrowAddress} to spend ${approvalAmount} tokens`);

    // Estimate gas
    const gasEstimate = await tokenContract.approve.estimateGas(escrowAddress, approvalAmount);
    const gasLimit = (gasEstimate * 120n) / 100n;

    // Send approval transaction
    const tx = await tokenContract.approve(escrowAddress, approvalAmount, { gasLimit });
    console.log(`[Auto-Approve] Approval tx sent: ${tx.hash}`);

    // Wait for confirmation
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Approval transaction failed");
    }

    console.log(`[Auto-Approve] Escrow approved for ${walletAddress}, txHash: ${tx.hash}`);

    return {
      success: true,
      txHash: tx.hash,
    };
  } catch (error) {
    console.error(`[Auto-Approve] Failed:`, error);

    // Check if it's an out of gas error - that's expected for new wallets without gas
    if (isOutOfGasError(error)) {
      console.log(`[Auto-Approve] User ${walletAddress} doesn't have gas yet, will approve later`);
      return { success: false, error: "Insufficient gas", code: "OUT_OF_GAS" };
    }

    return {
      success: false,
      error: error instanceof Error ? error.message : "Auto-approval failed",
    };
  }
}

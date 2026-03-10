import { ethers } from "ethers";
import { mintTokens, TOKENS_PER_TIER, isTokenConfigured } from "./momaiToken";

// Contract ABI - only the functions we need
const CONTRACT_ABI = [
  "function mint(address to, uint8 tier, uint32 callsPerMonth, uint64 expiresAt, string calldata purchaseChain) external returns (uint256)",
  "function extendPass(uint256 tokenId, uint64 newExpiresAt) external",
  "function upgradePass(uint256 tokenId, uint8 newTier, uint32 newCallsPerMonth) external",
  "function isValid(uint256 tokenId) external view returns (bool)",
  "function hasValidPass(address owner) external view returns (bool)",
  "function getValidPassForOwner(address owner) external view returns (uint256)",
  "function getPassInfo(uint256 tokenId) external view returns (uint8 tier, uint32 callsPerMonth, uint64 startDate, uint64 expiresAt, string purchaseChain, bool valid)",
  "function daysRemaining(uint256 tokenId) external view returns (uint256)",
  "function balanceOf(address owner) external view returns (uint256)",
  "function tokenOfOwnerByIndex(address owner, uint256 index) external view returns (uint256)",
  "event PassMinted(uint256 indexed tokenId, address indexed to, uint8 tier, uint32 callsPerMonth, uint64 expiresAt)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
];

// Tier constants matching the contract
export const TIER_PRO = 1;
export const TIER_PRO_PLUS = 2;

// Calls per month for each tier
export const CALLS_PER_TIER: Record<number, number> = {
  [TIER_PRO]: 30,
  [TIER_PRO_PLUS]: 75,
};

// Supported chains for NFT minting
export type NFTChain = "avalanche" | "avalancheFuji";

// Chain configuration
interface ChainConfig {
  name: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string;
  isTestnet: boolean;
}

// Multi-chain configuration from environment
const CHAIN_CONFIGS: Record<NFTChain, ChainConfig> = {
  avalanche: {
    name: "Avalanche",
    chainId: 43114,
    rpcUrl:
      process.env.AVALANCHE_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
    contractAddress: process.env.NFT_CONTRACT_ADDRESS_AVALANCHE || "",
    isTestnet: false,
  },
  avalancheFuji: {
    name: "Avalanche Fuji",
    chainId: 43113,
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    contractAddress: process.env.NFT_CONTRACT_ADDRESS_AVALANCHE_FUJI || "",
    isTestnet: true,
  },
};

// Private key for minting (same wallet deploys on all chains)
const NFT_MINTING_PRIVATE_KEY = process.env.NFT_MINTING_PRIVATE_KEY || "";

// Default chain for minting (Avalanche Fuji for testnet, Avalanche for mainnet)
const DEFAULT_MINT_CHAIN: NFTChain = "avalancheFuji";

// Startup log for NFT config
console.log("[NFT Minting] ========== NFT CONFIG ==========");
console.log(`[NFT Minting] NFT_MINTING_PRIVATE_KEY present: ${!!NFT_MINTING_PRIVATE_KEY}`);
for (const [chain, config] of Object.entries(CHAIN_CONFIGS)) {
  console.log(`[NFT Minting]   ${chain}: contractAddress=${config.contractAddress || "NOT SET"}`);
}
console.log(`[NFT Minting] Configured chains: ${getConfiguredChains().join(", ") || "NONE"}`);
console.log("[NFT Minting] ========== END NFT CONFIG ==========");

// Interface for pass info returned from contract
export interface SeasonPassInfo {
  tokenId: string;
  tier: number;
  tierName: string;
  callsPerMonth: number;
  startDate: Date;
  expiresAt: Date;
  purchaseChain: string;
  isValid: boolean;
  daysRemaining: number;
  chain: NFTChain;
}

// Interface for mint result
export interface MintResult {
  success: boolean;
  tokenId?: string;
  txHash?: string;
  chain?: NFTChain;
  error?: string;
  // MOMAI token minting result
  tokensMinted?: number;
  tokensTxHash?: string;
}

/**
 * Get chain config, returns null if not configured
 */
function getChainConfig(chain: NFTChain): ChainConfig | null {
  const config = CHAIN_CONFIGS[chain];
  if (!config.contractAddress) {
    return null;
  }
  return config;
}

/**
 * Check if NFT minting is configured for a specific chain
 */
export function isNFTMintingConfigured(chain?: NFTChain): boolean {
  if (!NFT_MINTING_PRIVATE_KEY) {
    return false;
  }

  if (chain) {
    return !!getChainConfig(chain);
  }

  // Check if any chain is configured
  return Object.keys(CHAIN_CONFIGS).some(
    (c) => !!CHAIN_CONFIGS[c as NFTChain].contractAddress,
  );
}

/**
 * Get list of configured chains
 */
export function getConfiguredChains(): NFTChain[] {
  return (Object.keys(CHAIN_CONFIGS) as NFTChain[]).filter(
    (chain) => !!CHAIN_CONFIGS[chain].contractAddress,
  );
}

/**
 * Map network name to NFT chain
 */
export function networkToNFTChain(network: string): NFTChain | null {
  const mapping: Record<string, NFTChain> = {
    avalanche: "avalanche",
    avalancheFuji: "avalancheFuji",
    fuji: "avalancheFuji",
  };
  return mapping[network.toLowerCase()] || null;
}

/**
 * Get a provider for a specific chain
 */
function getProvider(chain: NFTChain): ethers.JsonRpcProvider {
  const config = CHAIN_CONFIGS[chain];
  return new ethers.JsonRpcProvider(config.rpcUrl);
}

/**
 * Get a wallet instance for minting on a specific chain
 */
function getMintingWallet(chain: NFTChain): ethers.Wallet {
  if (!NFT_MINTING_PRIVATE_KEY) {
    throw new Error("NFT_MINTING_PRIVATE_KEY not configured");
  }
  const provider = getProvider(chain);
  return new ethers.Wallet(NFT_MINTING_PRIVATE_KEY, provider);
}

/**
 * Get read-only contract instance for a specific chain
 */
function getReadOnlyContract(chain: NFTChain): ethers.Contract {
  const config = getChainConfig(chain);
  if (!config) {
    throw new Error(`NFT contract not configured for ${chain}`);
  }
  const provider = getProvider(chain);
  return new ethers.Contract(config.contractAddress, CONTRACT_ABI, provider);
}

/**
 * Get contract instance with signer for minting
 */
function getMintingContract(chain: NFTChain): ethers.Contract {
  const config = getChainConfig(chain);
  if (!config) {
    throw new Error(`NFT contract not configured for ${chain}`);
  }
  const wallet = getMintingWallet(chain);
  return new ethers.Contract(config.contractAddress, CONTRACT_ABI, wallet);
}

/**
 * Select the best chain for minting based on payment chain
 */
function selectMintChain(paymentNetwork: string): NFTChain {
  // Try to mint on the same chain as payment
  const preferredChain = networkToNFTChain(paymentNetwork);

  if (preferredChain && isNFTMintingConfigured(preferredChain)) {
    return preferredChain;
  }

  // Fallback to default chain if configured
  if (isNFTMintingConfigured(DEFAULT_MINT_CHAIN)) {
    return DEFAULT_MINT_CHAIN;
  }

  // Use first configured chain
  const configuredChains = getConfiguredChains();
  if (configuredChains.length > 0) {
    return configuredChains[0];
  }

  throw new Error("No NFT minting chains configured");
}

/**
 * Mint a new Season Pass NFT
 * @param toAddress Wallet address to mint to
 * @param tier Subscription tier ("pro" or "pro_plus")
 * @param expiresAt Expiration date
 * @param paymentNetwork Network where payment was made (used to select mint chain)
 * @param preferredChain Optional: force minting on a specific chain
 * @returns Mint result with tokenId, txHash, and chain
 */
export async function mintSeasonPass(
  toAddress: string,
  tier: "pro" | "pro_plus",
  expiresAt: Date,
  paymentNetwork: string,
  preferredChain?: NFTChain,
): Promise<MintResult> {
  // Select chain for minting
  let mintChain: NFTChain;
  try {
    mintChain = preferredChain || selectMintChain(paymentNetwork);
  } catch (error) {
    console.warn("NFT minting not configured, skipping mint");
    return { success: false, error: "NFT minting not configured" };
  }

  if (!isNFTMintingConfigured(mintChain)) {
    console.warn(`NFT minting not configured for ${mintChain}, skipping mint`);
    return {
      success: false,
      error: `NFT minting not configured for ${mintChain}`,
    };
  }

  try {
    const contract = getMintingContract(mintChain);
    const chainConfig = CHAIN_CONFIGS[mintChain];

    // Convert tier to number
    const tierNum = tier === "pro" ? TIER_PRO : TIER_PRO_PLUS;
    const callsPerMonth = CALLS_PER_TIER[tierNum];

    // Convert expiration to unix timestamp
    const expiresTimestamp = Math.floor(expiresAt.getTime() / 1000);

    console.log(
      `Minting Season Pass on ${chainConfig.name}: to=${toAddress}, tier=${tierNum}, calls=${callsPerMonth}, expires=${expiresTimestamp}, paymentChain=${paymentNetwork}`,
    );

    // Estimate gas first
    const gasEstimate = await contract.mint.estimateGas(
      toAddress,
      tierNum,
      callsPerMonth,
      expiresTimestamp,
      paymentNetwork,
    );

    // Add 20% buffer to gas estimate
    const gasLimit = (gasEstimate * 120n) / 100n;

    // Send mint transaction
    const tx = await contract.mint(
      toAddress,
      tierNum,
      callsPerMonth,
      expiresTimestamp,
      paymentNetwork,
      { gasLimit },
    );

    console.log(`Mint transaction sent on ${chainConfig.name}: ${tx.hash}`);

    // Wait for confirmation
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    // Parse tokenId from the Transfer event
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
        // Not our event, skip
      }
    }

    if (!tokenId) {
      // Try parsing PassMinted event
      for (const log of receipt.logs) {
        try {
          const parsed = contract.interface.parseLog({
            topics: log.topics as string[],
            data: log.data,
          });
          if (parsed?.name === "PassMinted") {
            tokenId = parsed.args[0].toString();
            break;
          }
        } catch {
          // Not our event, skip
        }
      }
    }

    console.log(
      `Season Pass minted on ${chainConfig.name}: tokenId=${tokenId}, txHash=${tx.hash}`,
    );

    // Mint MOMAI tokens to the user
    let tokensMinted: number | undefined;
    let tokensTxHash: string | undefined;

    if (isTokenConfigured()) {
      const tokenAmount = TOKENS_PER_TIER[tier] || 30;
      console.log(`Minting ${tokenAmount} MOMAI tokens to ${toAddress}`);

      const tokenResult = await mintTokens(toAddress, tokenAmount);
      if (tokenResult.success) {
        tokensMinted = tokenAmount;
        tokensTxHash = tokenResult.txHash;
        console.log(
          `MOMAI tokens minted: ${tokenAmount}, txHash: ${tokenResult.txHash}`,
        );
      } else {
        console.error(`Failed to mint MOMAI tokens: ${tokenResult.error}`);
      }
    }

    return {
      success: true,
      tokenId,
      txHash: tx.hash,
      chain: mintChain,
      tokensMinted,
      tokensTxHash,
    };
  } catch (error) {
    console.error(`Failed to mint Season Pass on ${mintChain}:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Minting failed",
    };
  }
}

/**
 * Extend an existing Season Pass
 * @param tokenId Token ID to extend
 * @param newExpiresAt New expiration date
 * @param chain Chain where the NFT exists
 */
export async function extendSeasonPass(
  tokenId: string,
  newExpiresAt: Date,
  chain: NFTChain,
): Promise<MintResult> {
  if (!isNFTMintingConfigured(chain)) {
    return { success: false, error: `NFT minting not configured for ${chain}` };
  }

  try {
    const contract = getMintingContract(chain);
    const expiresTimestamp = Math.floor(newExpiresAt.getTime() / 1000);

    const tx = await contract.extendPass(tokenId, expiresTimestamp);
    const receipt = await tx.wait();

    if (!receipt || receipt.status !== 1) {
      throw new Error("Transaction failed");
    }

    console.log(
      `Season Pass extended on ${chain}: tokenId=${tokenId}, txHash=${tx.hash}`,
    );

    return {
      success: true,
      tokenId,
      txHash: tx.hash,
      chain,
    };
  } catch (error) {
    console.error(`Failed to extend Season Pass on ${chain}:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Extension failed",
    };
  }
}

/**
 * Check if a wallet has a valid Season Pass on any configured chain
 * @param walletAddress Wallet to check
 * @returns True if wallet has a valid (non-expired) pass on any chain
 */
export async function hasValidSeasonPass(
  walletAddress: string,
): Promise<boolean> {
  const configuredChains = getConfiguredChains();

  for (const chain of configuredChains) {
    try {
      const contract = getReadOnlyContract(chain);
      const hasValid = await contract.hasValidPass(walletAddress);
      if (hasValid) {
        return true;
      }
    } catch (error) {
      console.error(`Failed to check Season Pass on ${chain}:`, error);
    }
  }

  return false;
}

/**
 * Get Season Pass info for a wallet (checks all configured chains)
 * @param walletAddress Wallet to check
 * @returns Season Pass info or null if no valid pass
 */
export async function getSeasonPassForWallet(
  walletAddress: string,
): Promise<SeasonPassInfo | null> {
  const configuredChains = getConfiguredChains();

  // Check all chains in parallel for faster response
  const chainChecks = configuredChains.map(async (chain) => {
    try {
      return await getSeasonPassForWalletOnChain(walletAddress, chain);
    } catch (error) {
      console.error(`Failed to get Season Pass on ${chain}:`, error);
      return null;
    }
  });

  // Wait for all chains with a timeout of 10 seconds
  const timeoutPromise = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), 10000),
  );

  const results = await Promise.race([
    Promise.all(chainChecks),
    timeoutPromise.then(() => [] as (SeasonPassInfo | null)[]),
  ]);

  // Find first valid pass
  const validPass = results.find((pass) => pass && pass.isValid);
  if (validPass) {
    return validPass;
  }

  // If no valid pass, return most recent expired pass
  const expiredPass = results.find((pass) => pass !== null);
  return expiredPass || null;
}

/**
 * Get Season Pass info for a wallet on a specific chain
 * Optimized to use hasValidPass and getValidPassForOwner for faster lookups
 */
export async function getSeasonPassForWalletOnChain(
  walletAddress: string,
  chain: NFTChain,
): Promise<SeasonPassInfo | null> {
  if (!isNFTMintingConfigured(chain)) {
    return null;
  }

  try {
    const contract = getReadOnlyContract(chain);

    // Fast path: Use hasValidPass to check if wallet has a valid pass (single RPC call)
    const hasValid = await contract.hasValidPass(walletAddress);

    if (hasValid) {
      // Get the valid pass token ID directly (single RPC call)
      const tokenId = await contract.getValidPassForOwner(walletAddress);

      // Get pass info and days remaining in parallel
      const [info, days] = await Promise.all([
        contract.getPassInfo(tokenId),
        contract.daysRemaining(tokenId),
      ]);

      return {
        tokenId: tokenId.toString(),
        tier: Number(info.tier),
        tierName: Number(info.tier) === TIER_PRO ? "pro" : "pro_plus",
        callsPerMonth: Number(info.callsPerMonth),
        startDate: new Date(Number(info.startDate) * 1000),
        expiresAt: new Date(Number(info.expiresAt) * 1000),
        purchaseChain: info.purchaseChain,
        isValid: true,
        daysRemaining: Number(days),
        chain,
      };
    }

    // No valid pass - check if they have any expired passes
    const balance = await contract.balanceOf(walletAddress);
    if (balance === 0n) {
      return null;
    }

    // Get most recent pass (last one)
    const tokenId = await contract.tokenOfOwnerByIndex(
      walletAddress,
      Number(balance) - 1,
    );
    const info = await contract.getPassInfo(tokenId);

    return {
      tokenId: tokenId.toString(),
      tier: Number(info.tier),
      tierName: Number(info.tier) === TIER_PRO ? "pro" : "pro_plus",
      callsPerMonth: Number(info.callsPerMonth),
      startDate: new Date(Number(info.startDate) * 1000),
      expiresAt: new Date(Number(info.expiresAt) * 1000),
      purchaseChain: info.purchaseChain,
      isValid: false,
      daysRemaining: 0,
      chain,
    };
  } catch (error) {
    console.error(`Failed to get Season Pass info on ${chain}:`, error);
    return null;
  }
}

/**
 * Get Season Pass info by token ID on a specific chain
 */
export async function getSeasonPassById(
  tokenId: string,
  chain: NFTChain,
): Promise<SeasonPassInfo | null> {
  if (!isNFTMintingConfigured(chain)) {
    return null;
  }

  try {
    const contract = getReadOnlyContract(chain);
    const info = await contract.getPassInfo(tokenId);
    const days = await contract.daysRemaining(tokenId);
    const valid = await contract.isValid(tokenId);

    return {
      tokenId,
      tier: Number(info.tier),
      tierName: Number(info.tier) === TIER_PRO ? "pro" : "pro_plus",
      callsPerMonth: Number(info.callsPerMonth),
      startDate: new Date(Number(info.startDate) * 1000),
      expiresAt: new Date(Number(info.expiresAt) * 1000),
      purchaseChain: info.purchaseChain,
      isValid: valid,
      daysRemaining: Number(days),
      chain,
    };
  } catch (error) {
    console.error(`Failed to get Season Pass by ID on ${chain}:`, error);
    return null;
  }
}

/**
 * Get all Season Passes for a wallet across all chains
 */
export async function getAllSeasonPassesForWallet(
  walletAddress: string,
): Promise<SeasonPassInfo[]> {
  const passes: SeasonPassInfo[] = [];
  const configuredChains = getConfiguredChains();

  for (const chain of configuredChains) {
    try {
      const contract = getReadOnlyContract(chain);
      const balance = await contract.balanceOf(walletAddress);

      for (let i = 0; i < Number(balance); i++) {
        const tokenId = await contract.tokenOfOwnerByIndex(walletAddress, i);
        const info = await contract.getPassInfo(tokenId);
        const days = await contract.daysRemaining(tokenId);
        const valid = await contract.isValid(tokenId);

        passes.push({
          tokenId: tokenId.toString(),
          tier: Number(info.tier),
          tierName: Number(info.tier) === TIER_PRO ? "pro" : "pro_plus",
          callsPerMonth: Number(info.callsPerMonth),
          startDate: new Date(Number(info.startDate) * 1000),
          expiresAt: new Date(Number(info.expiresAt) * 1000),
          purchaseChain: info.purchaseChain,
          isValid: valid,
          daysRemaining: Number(days),
          chain,
        });
      }
    } catch (error) {
      console.error(`Failed to get Season Passes on ${chain}:`, error);
    }
  }

  return passes;
}

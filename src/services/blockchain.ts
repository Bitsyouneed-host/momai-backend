import axios from "axios";
import { getAVAXPrice } from "./chainlinkOracle";

// Chain configurations
interface ChainConfig {
  name: string;
  chainId: number;
  rpcUrl: string;
  usdtAddress: string;
  blockExplorerApi: string;
}

const CHAINS: Record<string, ChainConfig> = {
  avalanche: {
    name: "Avalanche",
    chainId: 43114,
    rpcUrl:
      process.env.AVALANCHE_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
    usdtAddress: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7",
    blockExplorerApi: "https://api.snowtrace.io/api",
  },
  avalancheFuji: {
    name: "Avalanche Fuji",
    chainId: 43113,
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    usdtAddress: "0xb64808c1Aaf5374794aE91C7C6331f48367fec32", // MockUSDT (USDT.BMW)
    blockExplorerApi: "https://api-testnet.snowtrace.io/api",
  },
};

// Payment wallet address (where payments should be sent)
const PAYMENT_WALLET = (process.env.PAYMENT_WALLET_ADDRESS || "").toLowerCase();

// Expected prices in USDT (6 decimals)
const PRICES_USDT = {
  pro: 9990000, // 9.99 USDT
  pro_plus: 19990000, // 19.99 USDT
  calls_10: 6990000, // 6.99 USDT
  calls_25: 14990000, // 14.99 USDT
};

// Expected prices in USD for native token conversion
const PRICES_USD = {
  pro: 9.99,
  pro_plus: 19.99,
  calls_10: 6.99,
  calls_25: 14.99,
};

// AVAX price fetched from Chainlink price feed (see chainlinkOracle.ts)

// Allow 5% price tolerance for native tokens (more volatile)
const NATIVE_PRICE_TOLERANCE = 0.05;

// Allow 1% price tolerance for USDT
const PRICE_TOLERANCE = 0.01;

interface TransactionVerification {
  verified: boolean;
  error?: string;
  details?: {
    from: string;
    to: string;
    value: string;
    tokenAddress?: string;
    confirmations: number;
  };
}

/**
 * Get chain config by name or chain ID
 */
function getChainConfig(networkOrChainId: string | number): ChainConfig | null {
  if (typeof networkOrChainId === "number") {
    return (
      Object.values(CHAINS).find((c) => c.chainId === networkOrChainId) || null
    );
  }
  return CHAINS[networkOrChainId.toLowerCase()] || null;
}

/**
 * Verify a USDT transfer transaction
 */
export async function verifyUSDTTransfer(
  txHash: string,
  network: string,
  expectedAmount: number,
): Promise<TransactionVerification> {
  const chain = getChainConfig(network);

  if (!chain) {
    return { verified: false, error: `Unsupported network: ${network}` };
  }

  if (!PAYMENT_WALLET) {
    console.error("PAYMENT_WALLET_ADDRESS not configured");
    // In development, allow transactions without verification
    if (process.env.NODE_ENV === "development") {
      console.warn("DEV MODE: Skipping on-chain verification");
      return { verified: true };
    }
    return { verified: false, error: "Payment system not configured" };
  }

  try {
    // Get transaction receipt via RPC
    const receipt = await getTransactionReceipt(chain.rpcUrl, txHash);

    if (!receipt) {
      return { verified: false, error: "Transaction not found" };
    }

    // Check if transaction was successful
    if (receipt.status !== "0x1") {
      return { verified: false, error: "Transaction failed" };
    }

    // Parse USDT transfer from logs
    const transfer = parseUSDTTransfer(receipt.logs, chain.usdtAddress);

    if (!transfer) {
      return {
        verified: false,
        error: "No USDT transfer found in transaction",
      };
    }

    // Verify recipient is our payment wallet
    if (transfer.to.toLowerCase() !== PAYMENT_WALLET) {
      return {
        verified: false,
        error: `Invalid recipient. Expected ${PAYMENT_WALLET}, got ${transfer.to}`,
      };
    }

    // Verify amount (with tolerance)
    const minAmount = expectedAmount * (1 - PRICE_TOLERANCE);
    const maxAmount = expectedAmount * (1 + PRICE_TOLERANCE);

    if (transfer.value < minAmount || transfer.value > maxAmount) {
      return {
        verified: false,
        error: `Invalid amount. Expected ~${expectedAmount}, got ${transfer.value}`,
      };
    }

    // Get confirmations
    const blockNumber = parseInt(receipt.blockNumber, 16);
    const currentBlock = await getCurrentBlockNumber(chain.rpcUrl);
    const confirmations = currentBlock - blockNumber;

    // Require at least 1 confirmation
    if (confirmations < 1) {
      return { verified: false, error: "Transaction not yet confirmed" };
    }

    return {
      verified: true,
      details: {
        from: transfer.from,
        to: transfer.to,
        value: transfer.value.toString(),
        tokenAddress: chain.usdtAddress,
        confirmations,
      },
    };
  } catch (error) {
    console.error("Blockchain verification error:", error);
    return {
      verified: false,
      error: error instanceof Error ? error.message : "Verification failed",
    };
  }
}

/**
 * Verify a native token (AVAX) transfer transaction
 */
export async function verifyNativeTransfer(
  txHash: string,
  network: string,
  planId: string,
  tokenSymbol: string,
): Promise<TransactionVerification> {
  const chain = getChainConfig(network);

  if (!chain) {
    return { verified: false, error: `Unsupported network: ${network}` };
  }

  if (!PAYMENT_WALLET) {
    console.error("PAYMENT_WALLET_ADDRESS not configured");
    // In development, allow transactions without verification
    if (process.env.NODE_ENV === "development") {
      console.warn("DEV MODE: Skipping on-chain verification");
      return { verified: true };
    }
    return { verified: false, error: "Payment system not configured" };
  }

  try {
    // Get transaction details via RPC
    const tx = await getTransaction(chain.rpcUrl, txHash);

    if (!tx) {
      return { verified: false, error: "Transaction not found" };
    }

    // Get transaction receipt to check status
    const receipt = await getTransactionReceipt(chain.rpcUrl, txHash);

    if (!receipt) {
      return { verified: false, error: "Transaction receipt not found" };
    }

    // Check if transaction was successful
    if (receipt.status !== "0x1") {
      return { verified: false, error: "Transaction failed" };
    }

    // Verify recipient is our payment wallet
    if (tx.to.toLowerCase() !== PAYMENT_WALLET) {
      return {
        verified: false,
        error: `Invalid recipient. Expected ${PAYMENT_WALLET}, got ${tx.to}`,
      };
    }

    // Parse the value (in wei)
    const valueWei = BigInt(tx.value);
    const valueInToken = Number(valueWei) / 1e18;

    // Get expected USD amount
    const expectedUSD = PRICES_USD[planId as keyof typeof PRICES_USD] || 0;

    if (expectedUSD === 0) {
      return { verified: false, error: `Unknown plan: ${planId}` };
    }

    // Get token price from Chainlink
    if (tokenSymbol.toUpperCase() !== "AVAX") {
      return { verified: false, error: `Unknown token: ${tokenSymbol}` };
    }
    const tokenPrice = await getAVAXPrice();

    // Calculate expected amount in native token
    const expectedTokenAmount = expectedUSD / tokenPrice;

    // Verify amount (with higher tolerance for volatile native tokens)
    const minAmount = expectedTokenAmount * (1 - NATIVE_PRICE_TOLERANCE);
    const maxAmount = expectedTokenAmount * (1 + NATIVE_PRICE_TOLERANCE);

    if (valueInToken < minAmount || valueInToken > maxAmount) {
      return {
        verified: false,
        error: `Invalid amount. Expected ~${expectedTokenAmount.toFixed(6)} ${tokenSymbol}, got ${valueInToken.toFixed(6)} ${tokenSymbol}`,
      };
    }

    // Get confirmations
    const blockNumber = parseInt(receipt.blockNumber, 16);
    const currentBlock = await getCurrentBlockNumber(chain.rpcUrl);
    const confirmations = currentBlock - blockNumber;

    // Require at least 1 confirmation
    if (confirmations < 1) {
      return { verified: false, error: "Transaction not yet confirmed" };
    }

    return {
      verified: true,
      details: {
        from: tx.from,
        to: tx.to,
        value: valueInToken.toString(),
        confirmations,
      },
    };
  } catch (error) {
    console.error("Blockchain verification error:", error);
    return {
      verified: false,
      error: error instanceof Error ? error.message : "Verification failed",
    };
  }
}

/**
 * Get transaction details via JSON-RPC
 */
async function getTransaction(rpcUrl: string, txHash: string): Promise<any> {
  const response = await axios.post(rpcUrl, {
    jsonrpc: "2.0",
    method: "eth_getTransactionByHash",
    params: [txHash],
    id: 1,
  });

  return response.data.result;
}

/**
 * Get transaction receipt via JSON-RPC
 */
async function getTransactionReceipt(
  rpcUrl: string,
  txHash: string,
): Promise<any> {
  const response = await axios.post(rpcUrl, {
    jsonrpc: "2.0",
    method: "eth_getTransactionReceipt",
    params: [txHash],
    id: 1,
  });

  return response.data.result;
}

/**
 * Get current block number
 */
async function getCurrentBlockNumber(rpcUrl: string): Promise<number> {
  const response = await axios.post(rpcUrl, {
    jsonrpc: "2.0",
    method: "eth_blockNumber",
    params: [],
    id: 1,
  });

  return parseInt(response.data.result, 16);
}

/**
 * Parse USDT Transfer event from transaction logs
 */
function parseUSDTTransfer(
  logs: any[],
  usdtAddress: string,
): { from: string; to: string; value: number } | null {
  // ERC20 Transfer event signature
  const TRANSFER_TOPIC =
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

  for (const log of logs) {
    // Check if log is from USDT contract
    if (log.address.toLowerCase() !== usdtAddress.toLowerCase()) {
      continue;
    }

    // Check if it's a Transfer event
    if (log.topics[0] !== TRANSFER_TOPIC) {
      continue;
    }

    // Parse Transfer(address from, address to, uint256 value)
    const from = "0x" + log.topics[1].slice(26);
    const to = "0x" + log.topics[2].slice(26);
    const value = parseInt(log.data, 16);

    return { from, to, value };
  }

  return null;
}

/**
 * Get expected price for a plan or call pack (USDT - 6 decimals)
 */
export function getExpectedPrice(planId: string): number {
  return PRICES_USDT[planId as keyof typeof PRICES_USDT] || 0;
}

/**
 * Get expected price in USD for a plan or call pack
 */
export function getExpectedPriceUSD(planId: string): number {
  return PRICES_USD[planId as keyof typeof PRICES_USD] || 0;
}

/**
 * Check if blockchain verification is properly configured
 */
export function isBlockchainConfigured(): boolean {
  return !!PAYMENT_WALLET;
}

export { CHAINS, PAYMENT_WALLET };

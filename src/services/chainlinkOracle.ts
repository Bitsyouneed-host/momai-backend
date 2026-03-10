import axios from "axios";

// Chainlink AVAX/USD Price Feed addresses
const CHAINLINK_FEEDS: Record<string, string> = {
  avalanche: "0x0A77230d17318075983913bC2145DB16C7366156",
  avalancheFuji: "0x5498BB86BC934c8D34FDA08E81D444153d0D06aD",
};

// RPC URLs
const RPC_URLS: Record<string, string> = {
  avalanche:
    process.env.AVALANCHE_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
  avalancheFuji: "https://api.avax-test.network/ext/bc/C/rpc",
};

// Cache
let cachedPrice: { price: number; timestamp: number } | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_AVAX_PRICE = 35.0;

/**
 * Get AVAX/USD price from Chainlink price feed.
 * Uses a 5-minute cache. Falls back to default on failure.
 */
export async function getAVAXPrice(): Promise<number> {
  if (cachedPrice && Date.now() - cachedPrice.timestamp < CACHE_TTL_MS) {
    return cachedPrice.price;
  }

  const network =
    process.env.NODE_ENV === "production" ? "avalanche" : "avalancheFuji";
  const feedAddress = CHAINLINK_FEEDS[network];
  const rpcUrl = RPC_URLS[network];

  if (!feedAddress || !rpcUrl) {
    console.warn(
      `Chainlink feed not configured for ${network}, using default price`,
    );
    return DEFAULT_AVAX_PRICE;
  }

  try {
    const price = await fetchChainlinkPrice(rpcUrl, feedAddress);
    cachedPrice = { price, timestamp: Date.now() };
    console.log(`[Chainlink] AVAX/USD price: $${price.toFixed(2)}`);
    return price;
  } catch (error) {
    console.error("[Chainlink] Failed to fetch AVAX price:", error);
    if (cachedPrice) {
      console.warn(
        `[Chainlink] Using stale cached price: $${cachedPrice.price.toFixed(2)}`,
      );
      return cachedPrice.price;
    }
    return DEFAULT_AVAX_PRICE;
  }
}

/**
 * Call latestRoundData() on Chainlink aggregator via eth_call.
 * Returns: (roundId, answer, startedAt, updatedAt, answeredInRound)
 * answer has 8 decimals.
 */
async function fetchChainlinkPrice(
  rpcUrl: string,
  feedAddress: string,
): Promise<number> {
  const response = await axios.post(rpcUrl, {
    jsonrpc: "2.0",
    method: "eth_call",
    params: [
      {
        to: feedAddress,
        data: "0xfeaf968c", // latestRoundData()
      },
      "latest",
    ],
    id: 1,
  });

  const result = response.data.result;

  if (!result || result === "0x") {
    throw new Error("Empty response from Chainlink price feed");
  }

  // answer is the second 32-byte word (hex chars 66-130)
  const answerHex = "0x" + result.slice(66, 130);
  const answerRaw = BigInt(answerHex);

  // Chainlink returns 8 decimals
  const price = Number(answerRaw) / 1e8;

  // Sanity check
  if (price < 1 || price > 10000) {
    throw new Error(`Chainlink returned suspicious AVAX price: $${price}`);
  }

  return price;
}

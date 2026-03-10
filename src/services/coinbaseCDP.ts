/**
 * Coinbase CDP (Coinbase Developer Platform) Embedded Wallets Service
 *
 * Creates and manages embedded wallets via Coinbase's API.
 * Wallets are self-custodied with keys stored in Coinbase's secure enclaves.
 *
 * Required env vars:
 * - CDP_API_KEY_ID: Your CDP API key ID
 * - CDP_API_KEY_SECRET: Your CDP API key secret
 */

import crypto from "crypto";

// CDP API Configuration
const CDP_API_BASE_URL = "https://api.cdp.coinbase.com";
const CDP_API_KEY_ID = process.env.CDP_API_KEY_ID || "";
const CDP_API_KEY_SECRET = process.env.CDP_API_KEY_SECRET || "";

// Default network for wallet creation
const DEFAULT_NETWORK = process.env.CDP_DEFAULT_NETWORK || "avalanche-fuji";

export interface CDPWallet {
  id: string;
  networkId: string;
  defaultAddress: string;
  serverSignerStatus?: string;
}

export interface CDPWalletResult {
  success: boolean;
  wallet?: CDPWallet;
  error?: string;
}

export interface CDPTransactionResult {
  success: boolean;
  txHash?: string;
  error?: string;
}

// CDP API Response types
interface CDPWalletResponse {
  id: string;
  network_id: string;
  default_address?: {
    address_id: string;
  };
  server_signer_status?: string;
}

interface CDPAddressResponse {
  address_id: string;
}

interface CDPTransferResponse {
  transaction_hash: string;
}

interface CDPBalanceResponse {
  data?: Array<{
    asset?: {
      asset_id: string;
    };
    amount?: string;
  }>;
}

/**
 * Check if CDP is configured
 */
export function isCDPConfigured(): boolean {
  return !!(CDP_API_KEY_ID && CDP_API_KEY_SECRET);
}

/**
 * Generate JWT token for CDP API authentication
 */
function generateCDPAuthToken(): string {
  if (!CDP_API_KEY_ID || !CDP_API_KEY_SECRET) {
    throw new Error("CDP API credentials not configured");
  }

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: CDP_API_KEY_ID,
    iss: "cdp",
    aud: ["cdp_service"],
    nbf: now,
    exp: now + 120, // 2 minutes expiry
    uris: [],
  };

  // Create JWT header
  const header = {
    alg: "ES256",
    kid: CDP_API_KEY_ID,
    typ: "JWT",
    nonce: crypto.randomBytes(16).toString("hex"),
  };

  // For ES256, we need to use the private key to sign
  // The CDP_API_KEY_SECRET should be the EC private key in PEM format
  const headerB64 = Buffer.from(JSON.stringify(header)).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const message = `${headerB64}.${payloadB64}`;

  // Sign with ES256 (ECDSA with P-256 and SHA-256)
  const sign = crypto.createSign("SHA256");
  sign.update(message);
  sign.end();

  // The secret key needs to be in PEM format for crypto.sign
  let privateKey = CDP_API_KEY_SECRET;
  if (!privateKey.includes("-----BEGIN")) {
    // If it's just the raw key, wrap it in PEM format
    privateKey = `-----BEGIN EC PRIVATE KEY-----\n${privateKey}\n-----END EC PRIVATE KEY-----`;
  }

  const signature = sign.sign(privateKey, "base64url");

  return `${message}.${signature}`;
}

/**
 * Make authenticated request to CDP API
 */
async function cdpRequest(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const token = generateCDPAuthToken();

  const response = await fetch(`${CDP_API_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  return response;
}

/**
 * Create a new embedded wallet via Coinbase CDP
 */
export async function createCDPWallet(
  networkId: string = DEFAULT_NETWORK,
): Promise<CDPWalletResult> {
  if (!isCDPConfigured()) {
    return {
      success: false,
      error:
        "CDP API not configured. Set CDP_API_KEY_ID and CDP_API_KEY_SECRET.",
    };
  }

  try {
    const response = await cdpRequest("POST", "/platform/v1/wallets", {
      wallet: {
        network_id: networkId,
        use_server_signer: true,
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      return {
        success: false,
        error: `CDP API error: ${response.status} - ${JSON.stringify(errorData)}`,
      };
    }

    const data = (await response.json()) as CDPWalletResponse;

    return {
      success: true,
      wallet: {
        id: data.id,
        networkId: data.network_id,
        defaultAddress: data.default_address?.address_id || "",
        serverSignerStatus: data.server_signer_status,
      },
    };
  } catch (error) {
    console.error("CDP wallet creation error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Get wallet details from CDP
 */
export async function getCDPWallet(walletId: string): Promise<CDPWalletResult> {
  if (!isCDPConfigured()) {
    return {
      success: false,
      error: "CDP API not configured",
    };
  }

  try {
    const response = await cdpRequest(
      "GET",
      `/platform/v1/wallets/${walletId}`,
    );

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      return {
        success: false,
        error: `CDP API error: ${response.status} - ${JSON.stringify(errorData)}`,
      };
    }

    const data = (await response.json()) as CDPWalletResponse;

    return {
      success: true,
      wallet: {
        id: data.id,
        networkId: data.network_id,
        defaultAddress: data.default_address?.address_id || "",
        serverSignerStatus: data.server_signer_status,
      },
    };
  } catch (error) {
    console.error("CDP get wallet error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Create a new address for an existing wallet
 */
export async function createCDPAddress(
  walletId: string,
): Promise<{ success: boolean; address?: string; error?: string }> {
  if (!isCDPConfigured()) {
    return {
      success: false,
      error: "CDP API not configured",
    };
  }

  try {
    const response = await cdpRequest(
      "POST",
      `/platform/v1/wallets/${walletId}/addresses`,
      {},
    );

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      return {
        success: false,
        error: `CDP API error: ${response.status} - ${JSON.stringify(errorData)}`,
      };
    }

    const data = (await response.json()) as CDPAddressResponse;

    return {
      success: true,
      address: data.address_id,
    };
  } catch (error) {
    console.error("CDP create address error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Send a transaction from a CDP wallet
 * Note: This requires the wallet to have funds and proper permissions
 */
export async function sendCDPTransaction(
  walletId: string,
  addressId: string,
  to: string,
  amount: string, // In wei
  data?: string,
): Promise<CDPTransactionResult> {
  if (!isCDPConfigured()) {
    return {
      success: false,
      error: "CDP API not configured",
    };
  }

  try {
    // Create a transfer
    const response = await cdpRequest(
      "POST",
      `/platform/v1/wallets/${walletId}/addresses/${addressId}/transfers`,
      {
        amount,
        asset_id: "avax", // Native token
        destination: to,
        // If data is provided, this is a contract call
        ...(data && { data }),
      },
    );

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      return {
        success: false,
        error: `CDP API error: ${response.status} - ${JSON.stringify(errorData)}`,
      };
    }

    const result = (await response.json()) as CDPTransferResponse;

    return {
      success: true,
      txHash: result.transaction_hash,
    };
  } catch (error) {
    console.error("CDP transaction error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Get the balance of a CDP wallet address
 */
export async function getCDPBalance(
  walletId: string,
  addressId: string,
): Promise<{ success: boolean; balance?: string; error?: string }> {
  if (!isCDPConfigured()) {
    return {
      success: false,
      error: "CDP API not configured",
    };
  }

  try {
    const response = await cdpRequest(
      "GET",
      `/platform/v1/wallets/${walletId}/addresses/${addressId}/balances`,
    );

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      return {
        success: false,
        error: `CDP API error: ${response.status} - ${JSON.stringify(errorData)}`,
      };
    }

    const data = (await response.json()) as CDPBalanceResponse;
    const avaxBalance = data.data?.find((b) => b.asset?.asset_id === "avax");

    return {
      success: true,
      balance: avaxBalance?.amount || "0",
    };
  } catch (error) {
    console.error("CDP balance error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

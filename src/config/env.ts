import dotenv from "dotenv";

dotenv.config();

interface TwilioConfig {
  accountSid: string | undefined;
  authToken: string | undefined;
  phoneNumber: string | undefined;
}

interface RetellConfig {
  apiKey: string | undefined;
  phoneNumber: string | undefined;
  agentId: string | undefined;
  inboundAgentId: string | undefined;
}

interface GoogleConfig {
  placesApiKey: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
}

interface OpenAIConfig {
  apiKey: string | undefined;
}

interface AnthropicConfig {
  apiKey: string | undefined;
}

interface Config {
  port: number;
  nodeEnv: string;
  mongoUri: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  jwtRefreshExpiresIn: string;
  webhookBaseUrl: string;
  twilio: TwilioConfig;
  retell: RetellConfig;
  google: GoogleConfig;
  openai: OpenAIConfig;
  anthropic: AnthropicConfig;
  // Test mode - redirects all AI calls to this phone number instead of the business
  testModePhone: string | undefined;
}

const config: Config = {
  port: parseInt(process.env.PORT || "3000", 10),
  nodeEnv: process.env.NODE_ENV || "development",

  // MongoDB
  mongoUri: process.env.MONGODB_URI || "mongodb://localhost:27017/mom_ai",

  // JWT
  jwtSecret: process.env.JWT_SECRET || "default-secret-change-me",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "30d",

  // Webhook Base URL for Twilio callbacks
  webhookBaseUrl:
    process.env.WEBHOOK_BASE_URL ||
    "https://backend-production-5aa0.up.railway.app",

  // Twilio (SMS)
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    phoneNumber: process.env.TWILIO_PHONE_NUMBER,
  },

  // Retell.ai (AI phone calls)
  retell: {
    apiKey: process.env.RETELL_API_KEY,
    phoneNumber: process.env.RETELL_PHONE_NUMBER,
    agentId: process.env.RETELL_AGENT_ID,
    inboundAgentId: process.env.RETELL_INBOUND_AGENT_ID,
  },

  // Google APIs
  google: {
    placesApiKey: process.env.GOOGLE_PLACES_API_KEY,
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  },

  // OpenAI
  openai: {
    apiKey: process.env.OPENAI_API_KEY,
  },

  // Anthropic (Claude)
  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY,
  },

  // Test mode - when set, ALL AI calls go to this number instead of businesses
  testModePhone: process.env.TEST_MODE_PHONE,
};

export default config;

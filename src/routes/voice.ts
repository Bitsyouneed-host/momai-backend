import express, { Request, Response } from "express";
import { body } from "express-validator";
import { validate } from "../middleware/validation";
import { authenticate } from "../middleware/auth";
import {
  makeVoiceCall,
  endVoiceCall,
  getCallDetails,
  generateTwiML,
} from "../services/twilio";
import AppointmentRequest from "../models/AppointmentRequest";
import User, { SUBSCRIPTION_LIMITS, IUser } from "../models/User";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import config from "../config/env";
import { decryptApiKey } from "./users";
import {
  deductToken,
  hasTokens,
  getTokenBalance,
  isTokenConfigured,
} from "../services/momaiToken";

// Helper to check if user can make a call
interface CallCheckResult {
  canCall: boolean;
  reason?: string;
  usingOwnKey: boolean;
  callsRemaining?: number;
  tokensRemaining?: number;
  isFreeTrial?: boolean;
  useTokenSystem?: boolean;
}

async function checkUserCanMakeCall(userId: string): Promise<CallCheckResult> {
  const user = await User.findById(userId).select("+aiSettings.apiKey");

  if (!user) {
    return { canCall: false, reason: "User not found", usingOwnKey: false };
  }

  const subscription = user.subscription;
  const tier = subscription?.tier || "free";
  const limits = SUBSCRIPTION_LIMITS[tier];
  const walletAddress = subscription?.walletAddress;

  // Check if user has their own API key (BYOK)
  const hasOwnApiKey = !!user.aiSettings?.apiKey;

  // Free tier with own API key = unlimited calls
  if (tier === "free" && hasOwnApiKey) {
    return { canCall: true, usingOwnKey: true };
  }

  // Free tier without API key - check for free trial
  if (tier === "free" && !hasOwnApiKey) {
    // Allow 1 free trial call if not used yet
    if (!user.freeTrialUsed) {
      return {
        canCall: true,
        usingOwnKey: false,
        isFreeTrial: true,
        callsRemaining: 1,
      };
    }

    return {
      canCall: false,
      reason:
        "You've used your free trial. Please add your own API keys or upgrade to Pro to continue.",
      usingOwnKey: false,
    };
  }

  // Paid tier - check subscription status
  if (subscription?.status !== "active") {
    return {
      canCall: false,
      reason:
        "Your subscription is not active. Please renew to continue making calls.",
      usingOwnKey: false,
    };
  }

  // Check if MOMAI token system is configured and user has wallet
  console.log(
    `[Token Check] isTokenConfigured: ${isTokenConfigured()}, walletAddress: ${walletAddress}`,
  );
  if (isTokenConfigured() && walletAddress) {
    // Use token-based system
    const tokenBalance = await getTokenBalance(walletAddress);
    console.log(
      `[Token Check] Token balance for ${walletAddress}: ${tokenBalance}`,
    );

    if (tokenBalance <= 0) {
      // If they have their own key, allow them to use it
      if (hasOwnApiKey) {
        return {
          canCall: true,
          usingOwnKey: true,
          tokensRemaining: 0,
          useTokenSystem: true,
        };
      }
      return {
        canCall: false,
        reason:
          "You have no MOMAI tokens remaining. Please purchase more tokens to continue.",
        usingOwnKey: false,
        tokensRemaining: 0,
        useTokenSystem: true,
      };
    }

    return {
      canCall: true,
      usingOwnKey: false,
      tokensRemaining: tokenBalance,
      useTokenSystem: true,
    };
  }

  // Fallback to legacy call usage system
  // Check if we need to reset monthly usage
  const now = new Date();
  const resetDate = subscription?.callUsage?.resetDate;

  if (resetDate && now >= resetDate) {
    // Reset the usage counter
    await User.findByIdAndUpdate(userId, {
      "subscription.callUsage.used": 0,
      "subscription.callUsage.resetDate": getNextMonthReset(),
    });
    // Refresh user data
    const updatedUser = await User.findById(userId);
    if (updatedUser) {
      user.subscription = updatedUser.subscription;
    }
  }

  // Check call limits
  const callUsage = subscription?.callUsage || {
    used: 0,
    limit: limits.callsPerMonth,
    bonusCalls: 0,
  };
  const totalAvailable = callUsage.limit + callUsage.bonusCalls;
  const callsRemaining = totalAvailable - callUsage.used;

  if (callsRemaining <= 0) {
    // If they have their own key, allow them to use it
    if (hasOwnApiKey) {
      return { canCall: true, usingOwnKey: true, callsRemaining: 0 };
    }
    return {
      canCall: false,
      reason: `You've used all ${totalAvailable} calls this month. Add your own API key or purchase more calls.`,
      usingOwnKey: false,
      callsRemaining: 0,
    };
  }

  return {
    canCall: true,
    usingOwnKey: hasOwnApiKey && callsRemaining <= 0, // Use own key only if out of platform calls
    callsRemaining,
  };
}

// Helper to increment call usage
async function incrementCallUsage(userId: string): Promise<void> {
  await User.findByIdAndUpdate(userId, {
    $inc: { "subscription.callUsage.used": 1 },
  });
}

// Helper to get the first day of next month
function getNextMonthReset(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
}

const router = express.Router();

// Store active call sessions in memory (use Redis in production)
interface CallSession {
  appointmentRequestId: string;
  userId: string;
  transcript: Array<{ role: "ai" | "human"; text: string }>;
  state: "greeting" | "requesting" | "negotiating" | "confirming" | "closing";
  appointmentDetails?: { date?: string; time?: string; confirmed: boolean };
  usingOwnKey?: boolean;
}

const callSessions: Map<string, CallSession> = new Map();

// Base URL for webhooks
const WEBHOOK_BASE_URL = config.webhookBaseUrl;

// Helper to get user's AI client (either their own key or platform AI)
async function getUserAIClient(
  userId: string,
  usePlatformAI: boolean = false,
): Promise<{ provider: string; client: any; model: string } | null> {
  const user = await User.findById(userId).select("+aiSettings.apiKey");

  // If user has their own API key and we're not forcing platform AI, use their key
  if (!usePlatformAI && user?.aiSettings?.apiKey) {
    const apiKey = decryptApiKey(user.aiSettings.apiKey);
    const provider = user.aiSettings.provider || "openai";

    if (provider === "openai") {
      return {
        provider: "openai",
        client: new OpenAI({ apiKey }),
        model: user.aiSettings.openaiModel || "gpt-4-turbo-preview",
      };
    } else if (provider === "anthropic") {
      return {
        provider: "anthropic",
        client: new Anthropic({ apiKey }),
        model: user.aiSettings.anthropicModel || "claude-sonnet-4-20250514",
      };
    } else if (provider === "google") {
      return {
        provider: "google",
        client: { apiKey }, // Google uses REST API
        model: user.aiSettings.googleModel || "gemini-pro",
      };
    }
  }

  // Use platform AI for paid subscribers
  // Check for Anthropic first, then OpenAI
  if (usePlatformAI) {
    if (config.anthropic.apiKey) {
      return {
        provider: "anthropic",
        client: new Anthropic({ apiKey: config.anthropic.apiKey }),
        model: "claude-sonnet-4-20250514",
      };
    } else if (config.openai.apiKey) {
      return {
        provider: "openai",
        client: new OpenAI({ apiKey: config.openai.apiKey }),
        model: "gpt-4-turbo-preview",
      };
    }
  }

  return null;
}

// ==================== API ROUTES ====================

// Initiate a voice call for booking
router.post(
  "/call",
  authenticate,
  [
    body("appointmentRequestId")
      .notEmpty()
      .withMessage("Appointment request ID is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { appointmentRequestId } = req.body;
      const userId = req.user!._id.toString();

      // Check if user can make a call (subscription/usage limits)
      const callCheck = await checkUserCanMakeCall(userId);
      if (!callCheck.canCall) {
        res.status(403).json({
          success: false,
          message: callCheck.reason,
          data: {
            callsRemaining: callCheck.callsRemaining || 0,
            tokensRemaining: callCheck.tokensRemaining || 0,
            useTokenSystem: callCheck.useTokenSystem || false,
            requiresUpgrade: true,
          },
        });
        return;
      }

      // Get the appointment request
      const appointmentRequest =
        await AppointmentRequest.findById(appointmentRequestId).populate(
          "provider",
        );

      if (!appointmentRequest) {
        res.status(404).json({
          success: false,
          message: "Appointment request not found",
        });
        return;
      }

      const phoneNumber =
        appointmentRequest.providerPhone ||
        (appointmentRequest.provider as any)?.phone;

      if (!phoneNumber) {
        res.status(400).json({
          success: false,
          message: "No phone number available for this provider",
        });
        return;
      }

      // Get AI client - either user's own key or platform AI
      // usePlatformAI = true when user is on paid tier and NOT using their own key
      const usePlatformAI = !callCheck.usingOwnKey;
      const aiClient = await getUserAIClient(userId, usePlatformAI);

      if (!aiClient) {
        if (callCheck.usingOwnKey) {
          res.status(400).json({
            success: false,
            message:
              "Please configure your AI provider and API key in settings before making calls",
          });
        } else {
          res.status(500).json({
            success: false,
            message:
              "Platform AI is temporarily unavailable. Please try again later or add your own API key.",
          });
        }
        return;
      }

      // Initiate the call
      const result = await makeVoiceCall({
        to: phoneNumber,
        webhookUrl: `${WEBHOOK_BASE_URL}/api/voice/webhook/answer`,
        statusCallback: `${WEBHOOK_BASE_URL}/api/voice/webhook/status`,
        record: true,
      });

      if (result.callSid) {
        // Initialize call session with user ID for AI client lookup
        callSessions.set(result.callSid, {
          appointmentRequestId,
          userId,
          transcript: [],
          state: "greeting",
          usingOwnKey: callCheck.usingOwnKey,
        });

        // Update appointment request status
        appointmentRequest.status = "calling";
        appointmentRequest.callSid = result.callSid;
        await appointmentRequest.save();

        // Token deduction is now handled by the iOS app (user pays their own gas)
        // The iOS app calls spendMomaiToken() to transfer 1 token to backend wallet
        // Backend only increments legacy call usage for non-token users
        console.log(
          `[Token] Call initiated - usingOwnKey: ${callCheck.usingOwnKey}, useTokenSystem: ${callCheck.useTokenSystem}`,
        );
        if (!callCheck.usingOwnKey) {
          if (callCheck.useTokenSystem) {
            // MOMAI token system - iOS app already sent the token before this API call
            // User pays their own gas, no backend transaction needed
            console.log(
              `[Token] Token system active - iOS handles token transfer`,
            );
          } else {
            // Use legacy call usage system
            console.log(`[Token] Using legacy call usage system`);
            await incrementCallUsage(userId);
          }
        } else {
          console.log(`[Token] User is using own key, no token deduction`);
        }

        // Mark free trial as used
        if (callCheck.isFreeTrial) {
          await User.findByIdAndUpdate(userId, { freeTrialUsed: true });
        }
      }

      res.json({
        success: true,
        message: "Call initiated",
        data: {
          callSid: result.callSid,
          status: result.status,
          callsRemaining: callCheck.callsRemaining
            ? callCheck.callsRemaining - (callCheck.usingOwnKey ? 0 : 1)
            : undefined,
          tokensRemaining: callCheck.tokensRemaining
            ? callCheck.tokensRemaining - (callCheck.usingOwnKey ? 0 : 1)
            : undefined,
          useTokenSystem: callCheck.useTokenSystem || false,
          usingOwnKey: callCheck.usingOwnKey,
        },
      });
    } catch (error: any) {
      console.error("Voice call initiation error:", error);
      res.status(500).json({
        success: false,
        message: error.message || "Failed to initiate call",
      });
    }
  },
);

// End an active call
router.post(
  "/call/:callSid/end",
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { callSid } = req.params;

      await endVoiceCall(callSid);

      // Clean up session
      callSessions.delete(callSid);

      res.json({
        success: true,
        message: "Call ended",
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        message: error.message || "Failed to end call",
      });
    }
  },
);

// Get call status
router.get(
  "/call/:callSid",
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { callSid } = req.params;

      const details = await getCallDetails(callSid);
      const session = callSessions.get(callSid);

      res.json({
        success: true,
        data: {
          ...details,
          transcript: session?.transcript || [],
          state: session?.state || "unknown",
          appointmentDetails: session?.appointmentDetails,
        },
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        message: error.message || "Failed to get call status",
      });
    }
  },
);

// ==================== TWILIO WEBHOOKS ====================

// Called when the call is answered
router.post(
  "/webhook/answer",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { CallSid, To, From, CallStatus } = req.body;

      console.log(`Call ${CallSid} answered - Status: ${CallStatus}`);

      const session = callSessions.get(CallSid);

      if (!session) {
        // No session found, create a generic greeting
        res.type("text/xml");
        res.send(
          generateTwiML.greeting(
            "Hi, I'm calling to schedule an appointment. Do you have any availability this week?",
            `${WEBHOOK_BASE_URL}/api/voice/webhook/gather`,
          ),
        );
        return;
      }

      // Get appointment request details for personalized greeting
      const appointmentRequest = await AppointmentRequest.findById(
        session.appointmentRequestId,
      );

      let greeting = "Hi, I'm calling to schedule an appointment.";

      if (appointmentRequest) {
        const serviceType = appointmentRequest.serviceType || "an appointment";
        const preferredDates = appointmentRequest.preferredDates || [];

        greeting = `Hi, I'm calling to schedule ${serviceType}.`;

        if (preferredDates.length > 0) {
          const dateStr = preferredDates
            .slice(0, 2)
            .map((d: any) => {
              const date = new Date(d.date);
              return date.toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              });
            })
            .join(" or ");
          greeting += ` I was hoping for ${dateStr} if possible.`;
        }

        greeting += " Do you have any availability?";
      }

      // Add to transcript
      session.transcript.push({ role: "ai", text: greeting });

      res.type("text/xml");
      res.send(
        generateTwiML.greeting(
          greeting,
          `${WEBHOOK_BASE_URL}/api/voice/webhook/gather?callSid=${CallSid}`,
        ),
      );
    } catch (error) {
      console.error("Answer webhook error:", error);
      res.type("text/xml");
      res.send(generateTwiML.endCall("Sorry, there was an error. Goodbye."));
    }
  },
);

// Called when speech is gathered
router.post(
  "/webhook/gather",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { CallSid, SpeechResult, Confidence } = req.body;
      const callSid = (req.query.callSid as string) || CallSid;

      console.log(
        `Call ${callSid} - Speech: "${SpeechResult}" (confidence: ${Confidence})`,
      );

      const session = callSessions.get(callSid);

      if (!session || !SpeechResult) {
        res.type("text/xml");
        res.send(
          generateTwiML.conversation(
            "I'm sorry, I didn't catch that. Could you please repeat?",
            `${WEBHOOK_BASE_URL}/api/voice/webhook/gather?callSid=${callSid}`,
          ),
        );
        return;
      }

      // Add human response to transcript
      session.transcript.push({ role: "human", text: SpeechResult });

      // Generate AI response
      const aiResponse = await generateAIResponse(session, SpeechResult);

      // Add AI response to transcript
      session.transcript.push({ role: "ai", text: aiResponse.text });

      // Update session state
      session.state = aiResponse.nextState;
      if (aiResponse.appointmentDetails) {
        session.appointmentDetails = aiResponse.appointmentDetails;
      }

      // Check if we should end the call
      if (aiResponse.shouldEnd) {
        // Update appointment request with outcome
        const appointmentRequest = await AppointmentRequest.findById(
          session.appointmentRequestId,
        );
        if (appointmentRequest) {
          appointmentRequest.status = aiResponse.appointmentDetails?.confirmed
            ? "completed"
            : "failed";
          appointmentRequest.transcript = session.transcript;
          appointmentRequest.outcome = {
            success: aiResponse.appointmentDetails?.confirmed || false,
            appointmentDate: aiResponse.appointmentDetails?.date,
            appointmentTime: aiResponse.appointmentDetails?.time,
          };
          await appointmentRequest.save();
        }

        callSessions.delete(callSid);

        res.type("text/xml");
        res.send(generateTwiML.endCall(aiResponse.text));
        return;
      }

      res.type("text/xml");
      res.send(
        generateTwiML.conversation(
          aiResponse.text,
          `${WEBHOOK_BASE_URL}/api/voice/webhook/gather?callSid=${callSid}`,
        ),
      );
    } catch (error) {
      console.error("Gather webhook error:", error);
      res.type("text/xml");
      res.send(
        generateTwiML.conversation(
          "I'm sorry, I had trouble understanding. Could you repeat that?",
          `${WEBHOOK_BASE_URL}/api/voice/webhook/gather`,
        ),
      );
    }
  },
);

// Called for call status updates
router.post(
  "/webhook/status",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { CallSid, CallStatus, CallDuration } = req.body;

      console.log(
        `Call ${CallSid} status: ${CallStatus}, duration: ${CallDuration}s`,
      );

      if (
        CallStatus === "completed" ||
        CallStatus === "failed" ||
        CallStatus === "busy" ||
        CallStatus === "no-answer"
      ) {
        const session = callSessions.get(CallSid);

        if (session) {
          // Update appointment request
          const appointmentRequest = await AppointmentRequest.findById(
            session.appointmentRequestId,
          );

          if (appointmentRequest && appointmentRequest.status === "calling") {
            appointmentRequest.status =
              CallStatus === "completed" ? "completed" : "failed";
            appointmentRequest.transcript = session.transcript;
            await appointmentRequest.save();
          }

          callSessions.delete(CallSid);
        }
      }

      res.json({ success: true });
    } catch (error) {
      console.error("Status webhook error:", error);
      res.json({ success: false });
    }
  },
);

// ==================== AI RESPONSE GENERATION ====================

interface AIResponseResult {
  text: string;
  nextState:
    | "greeting"
    | "requesting"
    | "negotiating"
    | "confirming"
    | "closing";
  appointmentDetails?: { date?: string; time?: string; confirmed: boolean };
  shouldEnd: boolean;
}

async function generateAIResponse(
  session: CallSession,
  humanResponse: string,
): Promise<AIResponseResult> {
  const appointmentRequest = await AppointmentRequest.findById(
    session.appointmentRequestId,
  );

  // Get user's AI client - use platform AI if not using own key
  const usePlatformAI = !session.usingOwnKey;
  const aiConfig = await getUserAIClient(session.userId, usePlatformAI);

  if (!aiConfig) {
    console.error("No AI client configured for user:", session.userId);
    return {
      text: "I'm sorry, there was a technical issue. Goodbye.",
      nextState: "closing",
      shouldEnd: true,
    };
  }

  const conversationHistory = session.transcript
    .map((t) => `${t.role === "ai" ? "Assistant" : "Business"}: ${t.text}`)
    .join("\n");

  const prompt = `You are a friendly assistant on a phone call to book an appointment.

Service needed: ${appointmentRequest?.serviceType || "appointment"}
Preferred dates: ${appointmentRequest?.preferredDates?.map((d: any) => d.date).join(", ") || "flexible"}
Current conversation state: ${session.state}
${session.appointmentDetails ? `Current appointment details: ${JSON.stringify(session.appointmentDetails)}` : ""}

Conversation so far:
${conversationHistory}

The business just said: "${humanResponse}"

Generate your response. Rules:
1. Be natural, friendly, and brief (1-2 sentences)
2. If they offer a specific time, confirm it clearly
3. If unavailable, ask for alternatives
4. Once appointment is confirmed, thank them and say goodbye
5. If they say they're closed or can't help, politely end the call

Respond in JSON:
{
  "text": "your spoken response",
  "nextState": "greeting|requesting|negotiating|confirming|closing",
  "appointmentConfirmed": true/false,
  "appointmentDate": "date if mentioned",
  "appointmentTime": "time if mentioned",
  "shouldEnd": true/false
}`;

  try {
    let content: string | null = null;

    if (aiConfig.provider === "openai") {
      const openaiClient = aiConfig.client as OpenAI;
      const response = await openaiClient.chat.completions.create({
        model: aiConfig.model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: 200,
        temperature: 0.7,
        response_format: { type: "json_object" },
      });
      content = response.choices[0].message.content;
    } else if (aiConfig.provider === "anthropic") {
      const anthropicClient = aiConfig.client as Anthropic;
      const response = await anthropicClient.messages.create({
        model: aiConfig.model,
        max_tokens: 200,
        messages: [
          {
            role: "user",
            content: prompt + "\n\nRespond only with valid JSON.",
          },
        ],
      });
      content =
        response.content[0].type === "text" ? response.content[0].text : null;
    } else if (aiConfig.provider === "google") {
      // Google Gemini API
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1/models/${aiConfig.model}:generateContent?key=${aiConfig.client.apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [{ text: prompt + "\n\nRespond only with valid JSON." }],
              },
            ],
            generationConfig: { maxOutputTokens: 200, temperature: 0.7 },
          }),
        },
      );
      const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      content = data.candidates?.[0]?.content?.parts?.[0]?.text || null;
    }

    // Parse the JSON response
    const jsonMatch = content?.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch?.[0] || "{}");

    return {
      text: parsed.text || "I understand. Could you please repeat that?",
      nextState: parsed.nextState || session.state,
      appointmentDetails: parsed.appointmentConfirmed
        ? {
            date: parsed.appointmentDate,
            time: parsed.appointmentTime,
            confirmed: true,
          }
        : session.appointmentDetails,
      shouldEnd: parsed.shouldEnd || false,
    };
  } catch (error) {
    console.error("AI response generation error:", error);
    return {
      text: "I understand. What times do you have available?",
      nextState: "negotiating",
      shouldEnd: false,
    };
  }
}

export default router;

import express, { Request, Response } from "express";
import AppointmentRequest from "../models/AppointmentRequest";
import Appointment from "../models/Appointment";
import User from "../models/User";
import TokenSpend from "../models/TokenSpend";
import Transaction from "../models/Transaction";
import * as twilioService from "../services/twilio";
import * as retellService from "../services/retell";
import { getUserWalletAddress, getUserWalletChain } from "../utils/wallet";
import {
  deductToken,
  isTokenConfigured,
  getTokenInfo,
  refundTokenForBooking,
  releaseTokenToTreasury,
  isEscrowConfigured,
} from "../services/momaiToken";
import {
  sendBookingSuccessNotification,
  sendBookingFailureNotification,
  sendBookingInProgressNotification,
  sendBookingNoAnswerNotification,
  sendTokenRefundedNotification,
  sendBookingFailureWithOptionsNotification,
  sendProviderCallbackNotification,
} from "../services/notification";
import { IUser } from "../models/User";

const router = express.Router();

// ==========================================
// Phone Number Normalization Helpers
// ==========================================

// Normalize a phone number to digits-only for comparison
function normalizePhoneForLookup(phone: string): string {
  // Strip all non-digit characters
  const digits = phone.replace(/\D/g, "");
  // If it starts with "1" and has 11 digits, strip the leading "1" to get 10-digit US number
  if (digits.length === 11 && digits.startsWith("1")) {
    return digits.substring(1);
  }
  return digits;
}

// Generate phone number variants to match against database records
function generatePhoneVariants(phone: string): string[] {
  const digits = normalizePhoneForLookup(phone);
  if (!digits || digits.length < 10) return [phone];

  const variants: string[] = [
    phone, // Original as-is
    digits, // Just digits (e.g. "2125551234")
    `+1${digits}`, // E.164 US format (e.g. "+12125551234")
    `1${digits}`, // With country code, no plus (e.g. "12125551234")
    `+${digits}`, // With plus but no country code (e.g. "+2125551234")
    `(${digits.substring(0, 3)}) ${digits.substring(3, 6)}-${digits.substring(6)}`, // Formatted: (212) 555-1234
    `${digits.substring(0, 3)}-${digits.substring(3, 6)}-${digits.substring(6)}`, // Dashed: 212-555-1234
    `${digits.substring(0, 3)}.${digits.substring(3, 6)}.${digits.substring(6)}`, // Dotted: 212.555.1234
  ];

  return [...new Set(variants)]; // Deduplicate
}

// ==========================================
// Inbound Call Webhook (Provider Callbacks)
// ==========================================

router.post(
  "/retell/inbound",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { from_number, to_number, call_id, agent_id } = req.body;

      console.log("[Inbound Webhook] Provider calling back:", {
        from_number,
        to_number,
        call_id,
        agent_id,
      });

      // Generate phone variants to match against stored provider phones
      const phoneVariants = generatePhoneVariants(from_number || "");

      // Try to find a pending/voicemail booking that matches the caller's phone number
      // Priority: voicemail/callback status first (most likely to be a callback), then pending
      let bookingRequest = await AppointmentRequest.findOne({
        providerPhone: { $in: phoneVariants },
        status: { $in: ["voicemail", "callback", "pending", "no-answer"] },
      })
        .sort({ updatedAt: -1 })
        .populate("user");

      let dynamicVariables: Record<string, string> = {};
      let metadata: Record<string, string> = {};

      if (bookingRequest) {
        const user = bookingRequest.user as unknown as IUser;

        console.log(
          `[Inbound Webhook] Matched booking ${bookingRequest._id} for provider ${bookingRequest.providerName}`,
        );

        // Update booking status to in-progress
        bookingRequest.status = "in-progress";
        bookingRequest.resultNotes = `Provider called back - inbound call ${call_id}`;
        bookingRequest.aiCallId = call_id;
        bookingRequest.attempts.push({
          attemptedAt: new Date(),
          method: "call",
          service: "retell",
          callId: call_id,
          status: "inbound-callback",
          notes: "Provider called back",
        });
        await bookingRequest.save();

        // Build dynamic variables for the inbound agent prompt
        const preferredDatesStr =
          bookingRequest.preferredDates
            ?.map((pd, i) => {
              let parsedDate: Date;
              if (pd.date instanceof Date) {
                parsedDate = pd.date;
              } else {
                const dateStr = String(pd.date);
                if (dateStr.length === 10 && dateStr.includes("-")) {
                  parsedDate = new Date(`${dateStr}T12:00:00`);
                } else {
                  parsedDate = new Date(dateStr);
                }
              }
              const dateFormatted = parsedDate.toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              });
              let timeInfo = "";
              if (pd.specificTime) {
                timeInfo = ` at ${pd.specificTime}`;
              } else if (pd.timePreference && pd.timePreference !== "any") {
                timeInfo = ` in the ${pd.timePreference}`;
              }
              return `${i + 1}. ${dateFormatted}${timeInfo}`;
            })
            .join("; ") || "Flexible - any available time";

        dynamicVariables = {
          provider_name: bookingRequest.providerName || "the provider",
          client_name: user
            ? `${user.firstName} ${user.lastName}`
            : "the patient",
          client_phone: user?.phone || "not provided",
          service_type: bookingRequest.serviceType || "an appointment",
          booking_details:
            bookingRequest.requestDetails || "General appointment booking",
          preferred_dates: preferredDatesStr,
          estimated_duration: String(bookingRequest.estimatedDuration || 60),
          additional_notes: bookingRequest.resultNotes || "None",
          booking_request_id: bookingRequest._id.toString(),
        };

        metadata = {
          bookingRequestId: bookingRequest._id.toString(),
          userId: user?._id?.toString() || "",
          isInbound: "true",
        };

        // Send notification to user that their provider is calling back
        if (user) {
          sendProviderCallbackNotification(
            user,
            bookingRequest.providerName || "Your provider",
          ).catch((err) =>
            console.error(
              "Failed to send provider callback notification:",
              err,
            ),
          );
        }
      } else {
        // Unknown caller - no matching booking found
        console.log(
          `[Inbound Webhook] No matching booking for caller ${from_number}`,
        );

        dynamicVariables = {
          provider_name: "unknown",
          client_name: "unknown",
          client_phone: "unknown",
          service_type: "unknown",
          booking_details: "No pending booking found for this phone number",
          preferred_dates: "N/A",
          estimated_duration: "N/A",
          additional_notes: "Unknown caller - ask what this call is about",
          booking_request_id: "unknown",
        };

        metadata = {
          isInbound: "true",
          unknownCaller: "true",
        };
      }

      // Return dynamic variables and metadata to Retell
      // Retell injects these into the agent's prompt {{placeholders}}
      res.status(200).json({
        dynamic_variables: dynamicVariables,
        metadata,
      });
    } catch (error) {
      console.error("[Inbound Webhook] Error:", error);
      // Return a valid response even on error so Retell can still handle the call
      res.status(200).json({
        dynamic_variables: {
          provider_name: "caller",
          client_name: "unknown",
          client_phone: "unknown",
          service_type: "unknown",
          booking_details:
            "Error looking up booking. Please ask what this call is about.",
          preferred_dates: "N/A",
          estimated_duration: "N/A",
          additional_notes: "System error during lookup",
          booking_request_id: "unknown",
        },
        metadata: { isInbound: "true", error: "true" },
      });
    }
  },
);

// Helper to refund token on failed booking (if token was escrowed)
async function refundTokenIfEscrowed(
  bookingRequest: InstanceType<typeof AppointmentRequest>,
): Promise<void> {
  try {
    // Only refund if token was escrowed and not already refunded
    if (!bookingRequest.tokenEscrowed || bookingRequest.tokenRefunded) {
      console.log(
        `[Webhook] No refund needed for booking ${bookingRequest._id} (escrowed: ${bookingRequest.tokenEscrowed}, refunded: ${bookingRequest.tokenRefunded})`,
      );
      return;
    }

    const user = await User.findById(bookingRequest.user);
    if (!user) {
      console.error("User not found for token refund:", bookingRequest.user);
      return;
    }

    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);

    if (!walletAddress) {
      console.log("No wallet found for user, skipping token refund");
      return;
    }

    console.log(
      `[Webhook] Refunding token for failed booking ${bookingRequest._id} to ${walletAddress}`,
    );

    const result = await refundTokenForBooking(
      walletAddress,
      bookingRequest._id.toString(),
      walletChain,
    );

    if (result.success && result.txHash) {
      // Update booking request with refund info
      bookingRequest.tokenRefunded = true;
      bookingRequest.tokenRefundTxHash = result.txHash;
      await bookingRequest.save();

      // Record the refund transaction
      await Transaction.create({
        userId: user._id,
        walletAddress,
        type: "token_receive",
        tokenAmount: 1,
        txHash: result.txHash,
        chain: walletChain,
        status: "confirmed",
        reason: "booking_refund",
        description: `Token refunded for failed booking ${bookingRequest._id}`,
      });

      console.log(
        `[Webhook] Token refunded successfully, txHash: ${result.txHash}`,
      );
    } else {
      console.error(`[Webhook] Token refund failed: ${result.error}`);
    }
  } catch (error) {
    console.error("Error refunding token for booking:", error);
    // Don't throw - we don't want to fail the webhook if token refund fails
  }
}

// Helper to release escrowed token to treasury on successful booking
async function releaseTokenIfEscrowed(
  bookingRequest: InstanceType<typeof AppointmentRequest>,
): Promise<void> {
  try {
    // Only release if token was escrowed and not already released/refunded
    if (!bookingRequest.tokenEscrowed || bookingRequest.tokenRefunded) {
      console.log(
        `[Webhook] No token to release for booking ${bookingRequest._id} (escrowed: ${bookingRequest.tokenEscrowed}, refunded: ${bookingRequest.tokenRefunded})`,
      );
      return;
    }

    if (!isEscrowConfigured()) {
      console.log("[Webhook] Escrow contract not configured, skipping release");
      return;
    }

    const user = await User.findById(bookingRequest.user);
    if (!user) {
      console.error("User not found for token release:", bookingRequest.user);
      return;
    }

    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);

    console.log(
      `[Webhook] Releasing escrowed token to treasury for successful booking ${bookingRequest._id}`,
    );

    const result = await releaseTokenToTreasury(
      bookingRequest._id.toString(),
      walletChain,
    );

    if (result.success && result.txHash) {
      // Record the release transaction (token spent for successful call)
      await Transaction.create({
        userId: user._id,
        walletAddress,
        type: "token_spend",
        tokenAmount: 1,
        txHash: result.txHash,
        chain: walletChain,
        status: "confirmed",
        reason: "call",
        description: `Token released for successful booking ${bookingRequest._id}`,
      });

      console.log(
        `[Webhook] Token released to treasury successfully, txHash: ${result.txHash}`,
      );
    } else {
      console.error(`[Webhook] Token release failed: ${result.error}`);
    }
  } catch (error) {
    console.error("Error releasing token for booking:", error);
    // Don't throw - we don't want to fail the webhook if token release fails
  }
}

// Helper to deduct token on successful booking (LEGACY - kept for backwards compatibility)
// NOTE: With new escrow contract system, use releaseTokenIfEscrowed instead
async function deductTokenForBooking(
  bookingRequest: InstanceType<typeof AppointmentRequest>,
  reason: "call" | "cancel" | "reschedule" = "call",
): Promise<void> {
  try {
    // If token was already escrowed, release to treasury instead
    if (bookingRequest.tokenEscrowed) {
      await releaseTokenIfEscrowed(bookingRequest);
      return;
    }

    // Legacy flow for old bookings without escrow - direct token deduction
    const user = await User.findById(bookingRequest.user);
    if (!user) {
      console.error("User not found for token deduction:", bookingRequest.user);
      return;
    }

    const walletAddress = getUserWalletAddress(user);
    const walletChain = getUserWalletChain(user);

    if (!walletAddress) {
      console.log("No wallet found for user, skipping token deduction");
      return;
    }

    if (!isTokenConfigured(walletChain)) {
      console.log("Token system not configured for chain:", walletChain);
      return;
    }

    console.log(
      `Deducting token for ${reason} from ${walletAddress} on ${walletChain}`,
    );

    const result = await deductToken(walletAddress, reason, walletChain);

    if (result.success && result.txHash) {
      // Get token info for logging
      const tokenInfo = getTokenInfo(walletChain as any);

      // Log the token spend
      const tokenSpend = new TokenSpend({
        userId: user._id,
        walletAddress,
        txHash: result.txHash,
        reason,
        amount: 1,
        chain: walletChain,
        chainId: tokenInfo?.chainId || 43113,
        tokenAddress: tokenInfo?.address || "",
        appointmentRequestId: bookingRequest._id,
        providerName: bookingRequest.providerName,
      });

      await tokenSpend.save();
      console.log(`Token deducted successfully. TxHash: ${result.txHash}`);
    } else {
      console.error("Token deduction failed:", result.error);
    }
  } catch (error) {
    console.error("Error deducting token for booking:", error);
    // Don't throw - we don't want to fail the booking if token deduction fails
  }
}

interface ParsedResult {
  intent?: string;
  appointmentBooked?: boolean;
  appointmentDate?: string | null;
  appointmentTime?: string | null;
  notes?: string;
}

// Helper to detect if call went to voicemail based on transcript
function detectVoicemail(transcript?: string): boolean {
  if (!transcript) return false;

  const lowerTranscript = transcript.toLowerCase();

  const voicemailPhrases = [
    // Common carrier voicemail messages
    "forwarded to voicemail",
    "has been forwarded to voicemail",
    "call has been forwarded to voicemail",
    "the person you're trying to reach is not available",
    "the person you are trying to reach is not available",
    "the person you are calling is not available",
    "at the tone please record",
    "at the tone, please record",
    // Generic voicemail phrases
    "please leave a message",
    "leave a message after",
    "leave your message",
    "you have reached the voicemail",
    "reached the voicemail",
    "voicemail box",
    "no one is available to take your call",
    "leave your name and number",
    "at the tone",
    "record your message",
    "is not available right now",
    "please record your message",
    "after the beep",
    "mailbox is full",
    "voicemail greeting",
    "i'm not available",
    "i am not available",
    "can't come to the phone",
    "cannot come to the phone",
    "unable to take your call",
    "when you have finished recording",
    "you may hang up",
    // Single word detection as fallback
    "voicemail",
  ];

  return voicemailPhrases.some((phrase) => lowerTranscript.includes(phrase));
}

// Helper to schedule a retry call by persisting a future scheduledFor time
// instead of using setTimeout (which is lost on server restart)
async function scheduleRetryCall(
  bookingRequest: InstanceType<typeof AppointmentRequest>,
  delayMs: number = 60000,
): Promise<void> {
  try {
    const maxRetries = bookingRequest.maxAttempts || 3;
    const currentAttempts = bookingRequest.attempts?.length || 1;

    if (currentAttempts >= maxRetries) {
      console.log(
        `[Webhook] Max retries (${maxRetries}) reached for booking ${bookingRequest._id}. Not retrying.`,
      );
      // Max retries exhausted — auto-refund token
      await refundTokenIfEscrowed(bookingRequest);
      return;
    }

    const retryAt = new Date(Date.now() + delayMs);
    console.log(
      `[Webhook] Scheduling persistent retry for booking ${bookingRequest._id} at ${retryAt.toISOString()} (attempt ${currentAttempts + 1}/${maxRetries})`,
    );

    // Set scheduledFor so the scheduler cron picks it up
    bookingRequest.status = "pending";
    bookingRequest.scheduledFor = retryAt;
    await bookingRequest.save();
  } catch (error) {
    console.error(`[Webhook] Error scheduling retry:`, error);
  }
}

router.post(
  "/twilio/sms",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { From, Body, MessageSid } = req.body;

      console.log("Twilio SMS webhook received:", { From, Body, MessageSid });

      const bookingRequest = await AppointmentRequest.findOne({
        providerPhone: From,
        aiService: "twilio",
        status: "in-progress",
      }).sort({ createdAt: -1 });

      if (!bookingRequest) {
        console.log("No active booking request found for:", From);
        res.status(200).send("<Response></Response>");
        return;
      }

      const parsed = twilioService.parseIncomingSMS(Body);

      bookingRequest.aiTranscript =
        (bookingRequest.aiTranscript || "") + `\nProvider: ${Body}`;

      if (parsed.intent === "confirmed") {
        bookingRequest.status = "success";
        bookingRequest.resultNotes = `Confirmed via SMS: ${Body}`;
        bookingRequest.completedAt = new Date();

        const appointment = await createAppointmentFromBooking(
          bookingRequest,
          parsed,
        );

        // Token already escrowed upfront - no additional deduction needed
        // (deductTokenForBooking will skip if tokenEscrowed is true)
        await deductTokenForBooking(bookingRequest, "call");

        // Send success notification (fire and forget)
        const user = await User.findById(bookingRequest.user);
        if (user) {
          sendBookingSuccessNotification(user, appointment).catch((err) =>
            console.error("Failed to send booking success notification:", err),
          );
        }
      } else if (parsed.intent === "declined") {
        bookingRequest.status = "failed";
        bookingRequest.resultNotes = `Declined: ${Body}`;
        bookingRequest.completedAt = new Date();

        // DO NOT auto-refund token - keep it escrowed until user decides
        // User can: retry same provider, try new provider, or cancel (which refunds)
        console.log(
          `[Webhook] Booking ${bookingRequest._id} declined - token remains escrowed. User must choose: retry, new provider, or cancel.`,
        );

        // Send failure notification WITH options (fire and forget)
        const user = await User.findById(bookingRequest.user);
        if (user) {
          sendBookingFailureWithOptionsNotification(user, bookingRequest).catch(
            (err) =>
              console.error(
                "Failed to send booking failure notification:",
                err,
              ),
          );
        }
      } else if (parsed.intent === "callback_requested") {
        bookingRequest.status = "callback";
        bookingRequest.resultNotes = `Callback requested: ${Body}`;
      }

      await bookingRequest.save();

      res.status(200).send("<Response></Response>");
    } catch (error) {
      console.error("Twilio webhook error:", error);
      res.status(500).send("<Response></Response>");
    }
  },
);

router.post(
  "/twilio/status",
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { MessageSid, MessageStatus, ErrorCode } = req.body;

      console.log("Twilio status webhook:", {
        MessageSid,
        MessageStatus,
        ErrorCode,
      });

      const bookingRequest = await AppointmentRequest.findOne({
        aiCallId: MessageSid,
      });

      if (bookingRequest) {
        if (MessageStatus === "failed" || MessageStatus === "undelivered") {
          bookingRequest.status = "failed";
          bookingRequest.resultNotes = `SMS failed: ${ErrorCode || MessageStatus}`;
          bookingRequest.completedAt = new Date();
          await bookingRequest.save();

          // Auto-refund token on SMS delivery failure
          await refundTokenIfEscrowed(bookingRequest);
          console.log(
            `[Webhook] SMS delivery failed for booking ${bookingRequest._id} — token refunded (if escrowed).`,
          );
        }
      }

      res.status(200).send("OK");
    } catch (error) {
      console.error("Twilio status webhook error:", error);
      res.status(500).send("Error");
    }
  },
);

interface RetellCall {
  call_id: string;
  transcript?: string;
  call_status?: string;
  metadata?: {
    bookingRequestId?: string;
    userId?: string;
    isInbound?: string;
    unknownCaller?: string;
  };
  call_analysis?: {
    call_summary?: string;
    custom_analysis_data?: {
      appointment_date?: string;
      appointment_time?: string;
    };
  };
}

router.post("/retell", async (req: Request, res: Response): Promise<void> => {
  try {
    const { event, call } = req.body as { event: string; call?: RetellCall };

    const isInbound = call?.metadata?.isInbound === "true";
    console.log(
      `Retell.ai webhook received (${isInbound ? "INBOUND" : "OUTBOUND"}):`,
      {
        event,
        call_id: call?.call_id,
        call_status: call?.call_status,
        disconnection_reason: (call as any)?.disconnection_reason,
        isInbound,
      },
    );

    if (!call || !call.call_id) {
      res.status(200).json({ received: true });
      return;
    }

    let bookingRequest;
    if (call.metadata?.bookingRequestId) {
      bookingRequest = await AppointmentRequest.findById(
        call.metadata.bookingRequestId,
      );
    } else {
      bookingRequest = await AppointmentRequest.findOne({
        aiCallId: call.call_id,
        aiService: "retell",
      });
    }

    if (!bookingRequest) {
      console.log("No booking request found for call:", call.call_id);
      res.status(200).json({ received: true });
      return;
    }

    // Idempotency: skip if booking is already in a terminal state and this is a duplicate event
    const terminalStatuses = ["success", "cancelled", "completed"];
    if (
      terminalStatuses.includes(bookingRequest.status) &&
      (event === "call_ended" || event === "call_not_connected")
    ) {
      console.log(
        `[Webhook] Booking ${bookingRequest._id} already in terminal state "${bookingRequest.status}" — ignoring duplicate ${event}`,
      );
      res.status(200).json({ received: true });
      return;
    }

    if (call.transcript) {
      bookingRequest.aiTranscript = call.transcript;
    }

    switch (event) {
      case "call_ended":
      case "call_not_connected": {
        // Handle both ended calls and calls that never connected (no answer, busy, etc.)
        const result = retellService.parseCallResult(call);
        console.log("[Webhook] parseCallResult:", JSON.stringify(result));
        console.log(
          "[Webhook] Transcript preview:",
          call.transcript?.substring(0, 200),
        );
        console.log(
          `[Webhook] Call direction: ${isInbound ? "INBOUND (provider callback)" : "OUTBOUND"}`,
        );
        const user = await User.findById(bookingRequest.user);

        if (result.appointmentBooked) {
          console.log("[Webhook] Appointment booked! Creating appointment...");
          bookingRequest.status = "success";
          bookingRequest.resultNotes = result.notes;
          bookingRequest.completedAt = new Date();

          const appointment = await createAppointmentFromBooking(
            bookingRequest,
            result,
          );
          console.log("[Webhook] Appointment created:", appointment?._id);

          // Token already escrowed upfront - no additional deduction needed
          // (deductTokenForBooking will skip if tokenEscrowed is true)
          await deductTokenForBooking(bookingRequest, "call");

          // Send success notification (fire and forget)
          if (user) {
            sendBookingSuccessNotification(user, appointment).catch((err) =>
              console.error(
                "Failed to send booking success notification:",
                err,
              ),
            );
          }
        } else {
          // Call ended without booking - check disconnection reason
          const disconnectionReason = (call as any)?.disconnection_reason;
          const isNoAnswer =
            disconnectionReason === "dial_no_answer" ||
            disconnectionReason === "dial_busy" ||
            disconnectionReason === "dial_failed";

          // Check if call went to voicemail
          const isVoicemail = detectVoicemail(call.transcript);

          console.log(
            `[Webhook] Call ended - status: ${call.call_status}, disconnection_reason: ${disconnectionReason}, voicemail_detected: ${isVoicemail}, isInbound: ${isInbound}`,
          );

          if (isInbound) {
            // INBOUND call (provider callback) ended without explicit booking detection
            // Don't immediately fail — the provider called back, so mark as callback
            // and let the user decide what to do
            const hasCallAnalysis = !!call.call_analysis?.call_summary;
            bookingRequest.status = "callback";
            bookingRequest.resultNotes =
              call.call_analysis?.call_summary ||
              result.notes ||
              `Provider called back but appointment was not confirmed during the call`;
            console.log(
              `[Webhook] Inbound call for booking ${bookingRequest._id} ended without booking — marked as "callback". Token remains escrowed.`,
            );

            // Notify user that the provider called back
            if (user) {
              sendProviderCallbackNotification(
                user,
                bookingRequest.providerName || "Your provider",
              ).catch((err) =>
                console.error(
                  "Failed to send provider callback notification:",
                  err,
                ),
              );
            }
          } else if (isVoicemail) {
            // Voicemail detected — agent always leaves a message with callback number
            bookingRequest.status = "voicemail";
            bookingRequest.resultNotes = `Voicemail message left with callback number — scheduling retry`;
            console.log(
              `[Webhook] Booking ${bookingRequest._id} - voicemail detected, message left. Scheduling retry in case provider doesn't call back...`,
            );

            await bookingRequest.save();

            // Schedule retry in case provider doesn't call back
            await scheduleRetryCall(bookingRequest, 120000);

            if (user) {
              sendBookingNoAnswerNotification(
                user,
                bookingRequest.providerName || "provider",
                true, // willRetry = true
              ).catch((err) =>
                console.error("Failed to send voicemail notification:", err),
              );
            }
          } else if (isNoAnswer) {
            // No answer on OUTBOUND call — schedule persistent retry
            bookingRequest.status = "no-answer";
            bookingRequest.resultNotes = `Call not answered: ${disconnectionReason} - scheduling retry`;
            console.log(
              `[Webhook] Booking ${bookingRequest._id} - no answer (${disconnectionReason}). Scheduling persistent retry...`,
            );

            await bookingRequest.save();

            // Persistent retry via scheduledFor (picked up by scheduler cron)
            await scheduleRetryCall(bookingRequest, 120000);

            if (user) {
              sendBookingNoAnswerNotification(
                user,
                bookingRequest.providerName || "provider",
                true,
              ).catch((err) =>
                console.error("Failed to send no-answer notification:", err),
              );
            }
          } else {
            // Call ended without explicit booking detection
            // Distinguish normal call completion from actual failures
            const isNormalEnd =
              disconnectionReason === "agent_hangup" ||
              disconnectionReason === "user_hangup" ||
              disconnectionReason === "call_transfer" ||
              disconnectionReason === "end_call" ||
              !disconnectionReason;

            if (isNormalEnd) {
              // Agent or provider hung up normally — call happened, conversation completed
              // Don't mark as failed; mark as completed and let call_analyzed update with details
              bookingRequest.status = "completed";
              bookingRequest.resultNotes =
                result.notes ||
                `Call completed — awaiting call analysis for details`;
              bookingRequest.completedAt = new Date();
              console.log(
                `[Webhook] Booking ${bookingRequest._id} call completed normally (${disconnectionReason || "no reason"}). Marked as "completed".`,
              );

              if (user) {
                sendBookingInProgressNotification(
                  user,
                  bookingRequest.providerName || "provider",
                ).catch((err) =>
                  console.error(
                    "Failed to send call completed notification:",
                    err,
                  ),
                );
              }
            } else if (disconnectionReason === "machine_detected") {
              // Answering machine detected by Retell before agent could speak
              // Treat like voicemail — schedule a retry so the agent can call back
              bookingRequest.status = "voicemail";
              bookingRequest.resultNotes = `Answering machine detected — scheduling retry`;
              console.log(
                `[Webhook] Booking ${bookingRequest._id} - machine detected. Scheduling persistent retry...`,
              );

              await bookingRequest.save();

              // Persistent retry via scheduledFor (picked up by scheduler cron)
              await scheduleRetryCall(bookingRequest, 120000);

              if (user) {
                sendBookingNoAnswerNotification(
                  user,
                  bookingRequest.providerName || "provider",
                  true,
                ).catch((err) =>
                  console.error("Failed to send machine detected notification:", err),
                );
              }
            } else {
              // Actual failure — error, max_duration, etc.
              bookingRequest.status = "failed";
              bookingRequest.resultNotes =
                result.notes ||
                `Call failed: ${disconnectionReason}`;
              bookingRequest.completedAt = new Date();

              // Auto-refund token on actual failure
              await refundTokenIfEscrowed(bookingRequest);
              console.log(
                `[Webhook] Booking ${bookingRequest._id} failed (${disconnectionReason}) — token refunded (if escrowed).`,
              );

              if (user) {
                sendBookingFailureWithOptionsNotification(
                  user,
                  bookingRequest,
                ).catch((err) =>
                  console.error(
                    "Failed to send booking failure notification:",
                    err,
                  ),
                );
              }
            }
          }
        }
        break;
      }

      case "call_started": {
        bookingRequest.status = "in-progress";

        // Send in-progress notification (fire and forget)
        const user = await User.findById(bookingRequest.user);
        if (user) {
          sendBookingInProgressNotification(
            user,
            bookingRequest.providerName || "provider",
          ).catch((err) =>
            console.error(
              "Failed to send booking in-progress notification:",
              err,
            ),
          );
        }
        break;
      }

      case "call_analyzed": {
        if (call.call_analysis) {
          bookingRequest.resultNotes = call.call_analysis.call_summary;

          // If booking was marked "completed" (call happened, no keywords detected),
          // check if the analysis confirms a booking was made
          if (bookingRequest.status === "completed" && call.call_analysis.custom_analysis_data) {
            const analysisData = call.call_analysis.custom_analysis_data;
            if (analysisData.appointment_date && analysisData.appointment_time) {
              console.log(
                `[Webhook] call_analyzed confirms booking for ${bookingRequest._id} — upgrading to success`,
              );
              bookingRequest.status = "success";

              const analysisResult: ParsedResult = {
                appointmentBooked: true,
                appointmentDate: analysisData.appointment_date,
                appointmentTime: analysisData.appointment_time,
                notes: call.call_analysis.call_summary,
              };

              const appointment = await createAppointmentFromBooking(
                bookingRequest,
                analysisResult,
              );

              await deductTokenForBooking(bookingRequest, "call");

              const user = await User.findById(bookingRequest.user);
              if (user) {
                sendBookingSuccessNotification(user, appointment).catch((err) =>
                  console.error(
                    "Failed to send booking success notification:",
                    err,
                  ),
                );
              }
            }
          }
        }
        break;
      }
    }

    const lastAttempt =
      bookingRequest.attempts[bookingRequest.attempts.length - 1];
    if (lastAttempt) {
      lastAttempt.status = call.call_status;
    }

    await bookingRequest.save();

    res.status(200).json({ received: true });
  } catch (error) {
    console.error("Retell.ai webhook error:", error);
    res.status(500).json({ error: "Webhook processing failed" });
  }
});

async function createAppointmentFromBooking(
  bookingRequest: InstanceType<typeof AppointmentRequest>,
  result: ParsedResult,
): Promise<InstanceType<typeof Appointment>> {
  try {
    let startTime = new Date();
    let endTime = new Date();

    if (result.appointmentDate && result.appointmentTime) {
      const dateStr = `${result.appointmentDate} ${result.appointmentTime}`;
      const parsed = new Date(dateStr);
      if (!isNaN(parsed.getTime())) {
        startTime = parsed;
      }
    } else if (
      bookingRequest.preferredDates &&
      bookingRequest.preferredDates.length > 0
    ) {
      startTime = new Date(bookingRequest.preferredDates[0].date);
    }

    const duration = bookingRequest.estimatedDuration || 60;
    endTime = new Date(startTime.getTime() + duration * 60 * 1000);

    const user = await User.findById(bookingRequest.user);

    const appointment = new Appointment({
      user: bookingRequest.user,
      title: bookingRequest.serviceType || "Appointment",
      description: bookingRequest.requestDetails,
      provider: bookingRequest.provider,
      providerName: bookingRequest.providerName,
      providerPhone: bookingRequest.providerPhone,
      startTime,
      endTime,
      status: "confirmed",
      bookingMethod:
        bookingRequest.contactMethod === "sms" ? "ai-sms" : "ai-call",
      bookingRequest: bookingRequest._id,
      notes: result.notes || bookingRequest.resultNotes,
      reminders: user?.notificationSettings?.reminderTimes?.map((minutes) => ({
        minutesBefore: minutes,
        type: "push" as const,
      })) || [{ minutesBefore: 60, type: "push" as const }],
    });

    await appointment.save();

    bookingRequest.bookedAppointment = appointment._id;
    await bookingRequest.save();

    return appointment;
  } catch (error) {
    console.error("Error creating appointment from booking:", error);
    throw error;
  }
}

export default router;

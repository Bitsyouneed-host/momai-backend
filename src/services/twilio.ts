import Twilio from "twilio";
import config from "../config/env";
import { IAppointmentRequest } from "../models/AppointmentRequest";
import { IProvider } from "../models/Provider";

let client: Twilio.Twilio | null = null;

const getClient = (): Twilio.Twilio | null => {
  if (!client && config.twilio.accountSid && config.twilio.authToken) {
    client = Twilio(config.twilio.accountSid, config.twilio.authToken);
  }
  return client;
};

interface SMSOptions {
  to: string;
  message: string;
}

interface SMSResult {
  success: boolean;
  messageId?: string;
  status?: string;
}

// Format phone number to E.164 format
const formatPhoneNumber = (phone: string): string => {
  // Remove all non-digit characters
  const digits = phone.replace(/\D/g, "");

  // If it already starts with country code (11 digits for US)
  if (digits.length === 11 && digits.startsWith("1")) {
    return `+${digits}`;
  }

  // If it's 10 digits (US number without country code)
  if (digits.length === 10) {
    return `+1${digits}`;
  }

  // If it already has a plus, return as is
  if (phone.startsWith("+")) {
    return phone;
  }

  // Default: add +1 for US
  return `+1${digits}`;
};

// General SMS sending function
export const sendSMS = async ({
  to,
  message,
}: SMSOptions): Promise<SMSResult> => {
  const twilioClient = getClient();

  if (!twilioClient) {
    throw new Error("Twilio client not configured");
  }

  // Format the phone number to E.164
  const formattedTo = formatPhoneNumber(to);

  console.log("Twilio SMS - From:", config.twilio.phoneNumber);
  console.log("Twilio SMS - To:", formattedTo);
  console.log("Twilio SMS - Original:", to);

  try {
    const response = await twilioClient.messages.create({
      body: message,
      from: config.twilio.phoneNumber,
      to: formattedTo,
    });

    console.log("Twilio SMS sent successfully:", response.sid, response.status);

    return {
      success: true,
      messageId: response.sid,
      status: response.status,
    };
  } catch (error: any) {
    console.error("Twilio SMS error code:", error.code);
    console.error("Twilio SMS error message:", error.message);

    // Provide more helpful error messages
    if (error.code === 21608) {
      throw new Error(
        "SMS cannot be sent: Twilio trial account can only send to verified numbers. " +
          "Please upgrade your Twilio account or verify this phone number in the Twilio console.",
      );
    }

    throw error;
  }
};

interface ParsedSMSResponse {
  intent: "confirmed" | "declined" | "callback_requested" | "response";
  raw: string;
  extractedDate?: string | null;
  extractedTime?: string | null;
}

export const sendBookingSMS = async ({
  to,
  message,
}: SMSOptions): Promise<SMSResult> => {
  const twilioClient = getClient();

  if (!twilioClient) {
    throw new Error("Twilio client not configured");
  }

  try {
    const response = await twilioClient.messages.create({
      body: message,
      from: config.twilio.phoneNumber,
      to: to,
    });

    return {
      success: true,
      messageId: response.sid,
      status: response.status,
    };
  } catch (error) {
    console.error("Twilio SMS error:", error);
    throw error;
  }
};

export const generateBookingMessage = (
  bookingRequest: IAppointmentRequest,
): string => {
  const { requestDetails, preferredDates, serviceType } = bookingRequest;

  let message = `Hi! I'd like to book an appointment`;

  if (serviceType) {
    message += ` for ${serviceType}`;
  }

  message += `. ${requestDetails}`;

  if (preferredDates && preferredDates.length > 0) {
    const dateOptions = preferredDates
      .map((pref) => {
        const date = new Date(pref.date).toLocaleDateString("en-US", {
          weekday: "long",
          month: "long",
          day: "numeric",
        });
        const time = pref.specificTime || pref.timePreference;
        return `${date} (${time})`;
      })
      .join(" or ");

    message += ` My preferred times are: ${dateOptions}.`;
  }

  message += ` Please let me know if any of these work. Thank you!`;

  return message;
};

export const sendBookingRequest = async (
  bookingRequest: IAppointmentRequest,
  provider: IProvider | null,
): Promise<SMSResult> => {
  const message = generateBookingMessage(bookingRequest);

  return await sendBookingSMS({
    to: provider?.phone || bookingRequest.providerPhone,
    message,
  });
};

// ==================== VOICE CALLING ====================

interface VoiceCallOptions {
  to: string;
  webhookUrl: string;
  callerId?: string;
  statusCallback?: string;
  record?: boolean;
}

interface VoiceCallResult {
  success: boolean;
  callSid?: string;
  status?: string;
}

// Initiate an outbound voice call
export const makeVoiceCall = async (
  options: VoiceCallOptions,
): Promise<VoiceCallResult> => {
  const twilioClient = getClient();

  if (!twilioClient) {
    throw new Error("Twilio client not configured");
  }

  const formattedTo = formatPhoneNumber(options.to);

  console.log("Twilio Voice - Initiating call to:", formattedTo);
  console.log("Twilio Voice - Webhook URL:", options.webhookUrl);

  try {
    const call = await twilioClient.calls.create({
      to: formattedTo,
      from: options.callerId || config.twilio.phoneNumber!,
      url: options.webhookUrl,
      statusCallback: options.statusCallback,
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      statusCallbackMethod: "POST",
      record: options.record || false,
    });

    console.log("Twilio Voice - Call initiated:", call.sid, call.status);

    return {
      success: true,
      callSid: call.sid,
      status: call.status,
    };
  } catch (error: any) {
    console.error("Twilio Voice error code:", error.code);
    console.error("Twilio Voice error message:", error.message);
    throw error;
  }
};

// End an active call
export const endVoiceCall = async (callSid: string): Promise<void> => {
  const twilioClient = getClient();

  if (!twilioClient) {
    throw new Error("Twilio client not configured");
  }

  try {
    await twilioClient.calls(callSid).update({ status: "completed" });
    console.log("Twilio Voice - Call ended:", callSid);
  } catch (error: any) {
    console.error("Twilio Voice end call error:", error.message);
    throw error;
  }
};

// Get call details
export const getCallDetails = async (callSid: string): Promise<any> => {
  const twilioClient = getClient();

  if (!twilioClient) {
    throw new Error("Twilio client not configured");
  }

  try {
    const call = await twilioClient.calls(callSid).fetch();
    return {
      sid: call.sid,
      status: call.status,
      direction: call.direction,
      duration: call.duration,
      from: call.from,
      to: call.to,
      startTime: call.startTime,
      endTime: call.endTime,
    };
  } catch (error: any) {
    console.error("Twilio get call details error:", error.message);
    throw error;
  }
};

// Generate TwiML for conversation flow
export const generateTwiML = {
  // Initial greeting - speaks and then gathers speech input
  greeting: (message: string, actionUrl: string): string => {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna">${escapeXml(message)}</Say>
  <Gather input="speech" timeout="5" speechTimeout="auto" action="${actionUrl}" method="POST">
    <Say voice="Polly.Joanna">I'm listening.</Say>
  </Gather>
  <Say voice="Polly.Joanna">I didn't catch that. Let me try again.</Say>
  <Redirect>${actionUrl}</Redirect>
</Response>`;
  },

  // Continue conversation - respond and gather more input
  conversation: (message: string, actionUrl: string): string => {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna">${escapeXml(message)}</Say>
  <Gather input="speech" timeout="5" speechTimeout="auto" action="${actionUrl}" method="POST">
  </Gather>
  <Say voice="Polly.Joanna">Are you still there?</Say>
  <Gather input="speech" timeout="5" speechTimeout="auto" action="${actionUrl}" method="POST">
  </Gather>
  <Say voice="Polly.Joanna">I'll try calling back later. Goodbye!</Say>
  <Hangup/>
</Response>`;
  },

  // End call with final message
  endCall: (message: string): string => {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna">${escapeXml(message)}</Say>
  <Hangup/>
</Response>`;
  },

  // Play hold music or wait
  hold: (seconds: number): string => {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Pause length="${seconds}"/>
</Response>`;
  },
};

// Helper to escape XML special characters
const escapeXml = (text: string): string => {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
};

export const parseIncomingSMS = (body: string): ParsedSMSResponse => {
  const lowerBody = body.toLowerCase();

  if (
    lowerBody.includes("yes") ||
    lowerBody.includes("confirmed") ||
    lowerBody.includes("booked") ||
    lowerBody.includes("appointment set")
  ) {
    return { intent: "confirmed", raw: body };
  }

  if (
    lowerBody.includes("no") ||
    lowerBody.includes("unavailable") ||
    lowerBody.includes("fully booked") ||
    lowerBody.includes("cannot")
  ) {
    return { intent: "declined", raw: body };
  }

  if (lowerBody.includes("call") || lowerBody.includes("phone")) {
    return { intent: "callback_requested", raw: body };
  }

  const datePattern = /(\d{1,2}\/\d{1,2}|\w+day|\d{1,2}(?:st|nd|rd|th)?)/i;
  const timePattern = /(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i;

  const dateMatch = body.match(datePattern);
  const timeMatch = body.match(timePattern);

  return {
    intent: "response",
    raw: body,
    extractedDate: dateMatch ? dateMatch[1] : null,
    extractedTime: timeMatch ? timeMatch[1] : null,
  };
};

export { getClient };

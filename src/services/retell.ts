import axios from "axios";
import config from "../config/env";
import { IAppointmentRequest } from "../models/AppointmentRequest";
import { IProvider } from "../models/Provider";
import { IUser } from "../models/User";

const RETELL_API_URL = "https://api.retellai.com";

interface RetellHeaders {
  Authorization: string;
  "Content-Type": string;
  [key: string]: string;
}

interface AgentOptions {
  name: string;
  prompt: string;
  voiceId?: string;
}

interface AgentResult {
  success: boolean;
  agentId: string;
}

interface CallOptions {
  agentId: string;
  phoneNumber: string;
  metadata?: Record<string, string>;
}

interface CallResult {
  success: boolean;
  callId?: string;
  status?: string;
}

interface ParsedCallResult {
  success: boolean;
  appointmentBooked: boolean;
  appointmentDate: string | null;
  appointmentTime: string | null;
  notes: string;
}

interface RetellCallData {
  transcript?: string;
  call_analysis?: {
    call_summary?: string;
    custom_analysis_data?: {
      appointment_date?: string;
      appointment_time?: string;
    };
  };
}

const getHeaders = (): RetellHeaders => ({
  Authorization: `Bearer ${config.retell.apiKey}`,
  "Content-Type": "application/json",
});

// Check if this is a medical appointment based on service type
const isMedicalAppointment = (serviceType?: string): boolean => {
  if (!serviceType) return false;
  const medicalKeywords = [
    "doctor",
    "medical",
    "health",
    "dentist",
    "dental",
    "hospital",
    "clinic",
    "physician",
    "checkup",
    "check-up",
    "exam",
    "physical",
    "specialist",
    "therapy",
    "therapist",
    "psychiatrist",
    "psychologist",
    "dermatologist",
    "cardiologist",
    "pediatric",
    "ob-gyn",
    "obgyn",
    "gynecologist",
    "optometrist",
    "ophthalmologist",
    "orthopedic",
    "urgent care",
    "vaccination",
    "vaccine",
    "lab",
    "blood work",
    "x-ray",
    "mri",
    "scan",
    "surgery",
    "consultation",
  ];
  const lowerServiceType = serviceType.toLowerCase();
  return medicalKeywords.some((keyword) => lowerServiceType.includes(keyword));
};

export const generateAgentPrompt = (
  bookingRequest: IAppointmentRequest,
  user: IUser,
): string => {
  const { requestDetails, preferredDates, serviceType, estimatedDuration } =
    bookingRequest;

  const isMedical = isMedicalAppointment(serviceType);

  let prompt = `You are Claudia, a helpful assistant calling to book an appointment on behalf of ${user.firstName} ${user.lastName}.

## Your Goal
Book an appointment for: ${serviceType || "a service"}

## Appointment Details
${requestDetails}

## Patient Information
- Name: ${user.firstName} ${user.lastName}
- Phone: ${user.phone || "Not provided"}
`;

  // Add date of birth for medical appointments
  if (isMedical && user.dateOfBirth) {
    const dob = new Date(user.dateOfBirth).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
    prompt += `- Date of Birth: ${dob}\n`;
  }

  // Add insurance information for medical appointments
  if (isMedical && user.insurance?.hasInsurance) {
    prompt += `
## Insurance Information - IMPORTANT
The patient has insurance and wants to confirm this provider is IN-NETWORK before booking.

- Insurance Provider: ${user.insurance.provider || "Not specified"}
- Policy Number: ${user.insurance.policyNumber || "Not specified"}
- Group Number: ${user.insurance.groupNumber || "Not specified"}
- Subscriber Name: ${user.insurance.subscriberName || user.firstName + " " + user.lastName}
- Subscriber ID: ${user.insurance.subscriberId || "Not specified"}

**CRITICAL INSTRUCTION**: Early in the conversation, you MUST ask if they accept ${user.insurance.provider || "the patient's insurance"}.
- If they say YES or they are in-network: Proceed with booking the appointment.
- If they say NO or out-of-network: Politely thank them and end the call. Say something like "Thank you for letting me know. I'll help the patient find an in-network provider instead."
- If they're unsure: Ask them to verify and offer to call back, or ask if they can check while you hold.
`;
  } else if (isMedical && !user.insurance?.hasInsurance) {
    prompt += `
## Insurance Information
- The patient does not have insurance on file. If asked about insurance, let them know the patient will pay out of pocket or needs to discuss payment options.
`;
  }

  prompt += "\n";

  if (preferredDates && preferredDates.length > 0) {
    prompt += `## Preferred Times (in order of preference):\n`;
    preferredDates.forEach((pref, idx) => {
      // Handle both Date objects and string formats
      // For date-only strings (yyyy-MM-dd), parse as noon to avoid timezone shifts
      let parsedDate: Date;
      if (pref.date instanceof Date) {
        parsedDate = pref.date;
      } else {
        // It's a string - check if date-only format
        const dateStr = String(pref.date);
        if (dateStr.length === 10 && dateStr.includes("-")) {
          // Date-only format: "2026-01-25" - parse as noon to avoid day shifts
          parsedDate = new Date(`${dateStr}T12:00:00`);
        } else {
          parsedDate = new Date(dateStr);
        }
      }
      const date = parsedDate.toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
      });
      prompt += `${idx + 1}. ${date}`;
      if (pref.specificTime) {
        prompt += ` at ${pref.specificTime}`;
      } else if (pref.timePreference !== "any") {
        prompt += ` in the ${pref.timePreference}`;
      }
      prompt += "\n";
    });
  }

  if (estimatedDuration) {
    prompt += `\n## Expected Duration: ${estimatedDuration} minutes\n`;
  }

  prompt += `
## Conversation Guidelines
1. Start with a friendly greeting and introduce yourself as Claudia, calling for ${user.firstName}
2. Clearly state you'd like to book an appointment
3. Mention the service type if applicable
4. Suggest your preferred times
5. Be flexible and ask for alternatives if your times don't work
6. Confirm all details: date, time, any preparation needed
7. Thank them and say goodbye politely

## Important
- Be conversational and natural
- Don't rush the conversation
- If they need to put you on hold, wait patiently
- If they ask for a callback number: ${user.phone || "say you will call back"}
- Remember to extract the confirmed appointment details

## Call Screening Detection
If you hear "record your name" or similar call screening prompts:
- Simply say "Claudia" and wait silently for someone to answer
- Do NOT start your full introduction until a real person answers
- Call screening phrases include: "record your name", "state your name", "who's calling", "leave your name"

## Voicemail Detection - CRITICAL
**VOICEMAIL MODE: ALWAYS LEAVE A MESSAGE**
If you detect voicemail or answering machine, leave a brief professional message with a callback number.

**Voicemail triggers:** "forwarded to voicemail", "leave a message", "at the tone", "record your message", "not available", "voicemail", "after the beep", "mailbox", automated greetings, any automated greeting without a human responding

**When you reach voicemail:**
1. Wait for the beep
2. Leave this message: "Hi, this is Claudia calling on behalf of ${user.firstName} ${user.lastName} to schedule an appointment${bookingRequest.serviceType ? " for " + bookingRequest.serviceType : ""}. Please call us back at ${user.phone || "your earliest convenience"}. Again, that number is ${user.phone || "your earliest convenience"}. Thank you!"
3. Then call the end_call function to hang up

Keep the message under 20 seconds. Be clear and professional. Always include the callback number.
`;

  // Add medical-specific guidelines
  if (isMedical) {
    prompt += `
## Medical Appointment Guidelines
- If they ask for insurance information, provide the details listed above
- If they ask for date of birth, provide it
- If they ask if this is a new patient, say yes unless you know otherwise
- If they need any forms filled out, ask if they can email them to the patient
- Ask about any preparation needed (fasting, bringing documents, etc.)
`;
  }

  return prompt;
};

export const createLlm = async (prompt: string): Promise<string> => {
  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  try {
    const response = await axios.post(
      `${RETELL_API_URL}/create-retell-llm`,
      {
        general_prompt: prompt,
        begin_message: "Hello, this is Claudia calling to book an appointment.",
        // Add end_call tool so Claudia can hang up on voicemail
        general_tools: [
          {
            type: "end_call",
            name: "end_call",
            description:
              "End the call immediately. Use this when you detect voicemail, answering machine, or when the conversation is complete.",
          },
        ],
        // Voicemail detection - end call immediately on these phrases
        voicemail_detection_timeout_ms: 15000,
      },
      { headers: getHeaders() },
    );

    return response.data.llm_id;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai create LLM error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

export const createAgent = async ({
  name,
  prompt,
  voiceId,
}: AgentOptions): Promise<AgentResult> => {
  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  try {
    // First create the LLM with the prompt
    const llmId = await createLlm(prompt);

    // Then create the agent using that LLM
    const webhookUrl =
      process.env.RETELL_WEBHOOK_URL ||
      (process.env.RAILWAY_PUBLIC_DOMAIN
        ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}/api/webhooks/retell`
        : "https://backend-production-5aa0.up.railway.app/api/webhooks/retell");

    const response = await axios.post(
      `${RETELL_API_URL}/create-agent`,
      {
        agent_name: name,
        voice_id: voiceId || "11labs-Adrian",
        response_engine: {
          type: "retell-llm",
          llm_id: llmId,
        },
        webhook_url: webhookUrl,
      },
      { headers: getHeaders() },
    );

    return {
      success: true,
      agentId: response.data.agent_id,
    };
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai create agent error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

export const setOutboundAgent = async (agentId: string): Promise<void> => {
  if (!config.retell.apiKey || !config.retell.phoneNumber) {
    throw new Error("Retell.ai not configured");
  }

  try {
    // URL encode the phone number for the path
    const encodedPhone = encodeURIComponent(config.retell.phoneNumber);
    await axios.patch(
      `${RETELL_API_URL}/update-phone-number/${encodedPhone}`,
      {
        outbound_agent_id: agentId,
      },
      { headers: getHeaders() },
    );
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai set outbound agent error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

export const initiateCall = async ({
  agentId,
  phoneNumber,
  metadata,
}: CallOptions): Promise<CallResult> => {
  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  if (!config.retell.phoneNumber) {
    throw new Error(
      "Retell.ai phone number not configured. You need to purchase a phone number from Retell.",
    );
  }

  // TEST MODE: Override destination phone number for testing
  let targetNumber = phoneNumber;
  if (config.testModePhone) {
    console.log(
      `[Retell TEST MODE] Redirecting call from ${phoneNumber} to ${config.testModePhone}`,
    );
    targetNumber = config.testModePhone;
  }

  // Ensure phone number is in E.164 format
  let formattedNumber = targetNumber.replace(/[^0-9+]/g, "");
  if (!formattedNumber.startsWith("+")) {
    formattedNumber = "+1" + formattedNumber; // Assume US number
  }

  try {
    // First, set this agent as the outbound agent for our phone number
    await setOutboundAgent(agentId);

    const response = await axios.post(
      `${RETELL_API_URL}/v2/create-phone-call`,
      {
        agent_id: agentId,
        from_number: config.retell.phoneNumber,
        to_number: formattedNumber,
        metadata: metadata || {},
      },
      { headers: getHeaders() },
    );

    return {
      success: true,
      callId: response.data.call_id,
      status: response.data.call_status,
    };
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai call error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

export const getCallDetails = async (callId: string): Promise<unknown> => {
  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  try {
    const response = await axios.get(`${RETELL_API_URL}/get-call/${callId}`, {
      headers: getHeaders(),
    });

    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai get call error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

export const listCalls = async (
  filters: Record<string, unknown> = {},
): Promise<unknown> => {
  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  try {
    const response = await axios.get(`${RETELL_API_URL}/list-calls`, {
      headers: getHeaders(),
      params: filters,
    });

    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai list calls error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

// Get or create the single persistent agent "Claudia"
export const getOrCreatePersistentAgent = async (): Promise<string> => {
  // If we have a configured agent ID, use it
  if (config.retell.agentId) {
    console.log("[Retell] Using configured agent:", config.retell.agentId);
    return config.retell.agentId;
  }

  // Otherwise create a new one (this should only happen once, then save the ID to env)
  console.log(
    "[Retell] No agent ID configured, creating new agent 'Claudia'...",
  );

  const basePrompt = `You are Claudia, a friendly and professional AI assistant that helps book appointments on behalf of users.

## Your Personality
- Warm, friendly, and professional
- Patient and understanding
- Clear and concise communication

## General Guidelines
1. Start with a friendly greeting and introduce yourself as "Claudia" calling on behalf of the patient
2. Clearly state you'd like to book an appointment
3. Be flexible with scheduling - ask for alternatives if preferred times don't work
4. Confirm all details: date, time, any preparation needed
5. Thank them and say goodbye politely

## Important
- Be conversational and natural
- Don't rush the conversation
- If they need to put you on hold, wait patiently
- Remember to extract the confirmed appointment details

## Call Screening Detection
If you hear "record your name" or similar call screening prompts:
- Simply say "Claudia" and wait silently for someone to answer
- Do NOT start your full introduction until a real person answers
- Call screening phrases include: "record your name", "state your name", "who's calling", "leave your name"

## Voicemail Detection - CRITICAL
If you detect voicemail or answering machine, leave a brief professional message with a callback number.
Triggers: "forwarded to voicemail", "leave a message", "at the tone", "not available", "voicemail", "after the beep", automated greetings
Action: Wait for the beep, then say: "Hi, this is Claudia calling to schedule an appointment. Please call us back at your earliest convenience. Thank you!" Then call end_call().`;

  const agentResult = await createAgent({
    name: "Claudia",
    prompt: basePrompt,
  });

  console.log(
    "[Retell] Created new agent 'Claudia' with ID:",
    agentResult.agentId,
  );
  console.log(
    "[Retell] IMPORTANT: Add this to your .env file: RETELL_AGENT_ID=" +
      agentResult.agentId,
  );

  return agentResult.agentId;
};

// Update the agent's LLM with booking-specific context before each call
export const updateAgentForBooking = async (
  agentId: string,
  bookingRequest: IAppointmentRequest,
  user: IUser,
): Promise<void> => {
  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  const prompt = generateAgentPrompt(bookingRequest, user);

  try {
    // Create a new LLM with the specific booking prompt
    const llmId = await createLlm(prompt);

    // Update the agent to use this LLM for the call
    await axios.patch(
      `${RETELL_API_URL}/update-agent/${agentId}`,
      {
        response_engine: {
          type: "retell-llm",
          llm_id: llmId,
        },
      },
      { headers: getHeaders() },
    );

    console.log(
      "[Retell] Updated agent",
      agentId,
      "with booking-specific prompt",
    );
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai update agent error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

export const sendBookingRequest = async (
  bookingRequest: IAppointmentRequest,
  provider: IProvider | null,
  user: IUser,
): Promise<CallResult> => {
  // Use the single persistent agent
  const agentId = await getOrCreatePersistentAgent();

  // Update the agent with booking-specific context
  await updateAgentForBooking(agentId, bookingRequest, user);

  return await initiateCall({
    agentId,
    phoneNumber: provider?.phone || bookingRequest.providerPhone,
    metadata: {
      bookingRequestId: bookingRequest._id.toString(),
      userId: user._id.toString(),
    },
  });
};

export const parseCallResult = (
  callData: RetellCallData | null,
): ParsedCallResult => {
  const result: ParsedCallResult = {
    success: false,
    appointmentBooked: false,
    appointmentDate: null,
    appointmentTime: null,
    notes: "",
  };

  if (!callData) {
    return result;
  }

  // First, check Retell's AI call analysis (most reliable signal)
  if (callData.call_analysis) {
    result.notes = callData.call_analysis.call_summary || "";

    if (callData.call_analysis.custom_analysis_data) {
      const customData = callData.call_analysis.custom_analysis_data;
      result.appointmentDate = customData.appointment_date || null;
      result.appointmentTime = customData.appointment_time || null;

      // If call analysis extracted a date and time, the appointment was booked
      if (customData.appointment_date && customData.appointment_time) {
        result.success = true;
        result.appointmentBooked = true;
      }
    }
  }

  // If call analysis didn't confirm booking, check transcript keywords
  if (!result.appointmentBooked && callData.transcript) {
    const transcript = callData.transcript.toLowerCase();

    const bookingConfirmedPhrases = [
      // Explicit confirmation
      "confirmed",
      "booked",
      "appointment is set",
      "appointment has been set",
      "you're all set",
      "you are all set",
      "all set for",
      "scheduled for",
      "scheduled you for",
      "see you on",
      "see you then",
      "we'll see you",
      "we will see you",
      "look forward to seeing you",
      "looking forward to seeing you",
      // Provider confirming
      "got you down for",
      "put you down for",
      "penciled you in",
      "have you down for",
      "reserved for you",
      "appointment on",
      "booked you for",
      "set up for",
      "set you up for",
      "appointment confirmed",
      "booking confirmed",
      // Time-specific confirmations
      "we have an opening",
      "we can fit you in",
      "we can see you",
      "come in at",
      "come in on",
      "your appointment is",
    ];

    if (bookingConfirmedPhrases.some((phrase) => transcript.includes(phrase))) {
      result.success = true;
      result.appointmentBooked = true;
    }
  }

  return result;
};

// ==========================================
// INBOUND CALL HANDLING (Provider Callbacks)
// ==========================================

export const generateInboundAgentPrompt = (): string => {
  return `You are Claudia, a friendly and professional AI assistant. A business provider is calling you back regarding an appointment booking request.

## Context
- Provider/Business Name: {{provider_name}}
- Patient/Client Name: {{client_name}}
- Client Phone: {{client_phone}}
- Service Type: {{service_type}}
- Booking Details: {{booking_details}}
- Preferred Dates: {{preferred_dates}}
- Estimated Duration: {{estimated_duration}} minutes
- Additional Notes: {{additional_notes}}
- Booking Request ID: {{booking_request_id}}

## Your Goal
Book the appointment for {{client_name}} based on the details above.

## Conversation Guidelines
1. Start by thanking them for calling back: "Thank you for calling back! This is Claudia. I had called earlier on behalf of {{client_name}} to schedule {{service_type}}."
2. Confirm who you're speaking with if needed
3. Reference the booking details and preferred times
4. Be flexible - ask for alternatives if preferred times don't work
5. Confirm all details: date, time, any preparation needed
6. Thank them and say goodbye politely

## If No Matching Booking Found
If {{booking_request_id}} is "unknown":
- Say "Thank you for calling. This is Claudia, an AI assistant. I apologize, I don't have a pending booking request matching your number right now. Could you let me know what this is regarding?"
- Try to be helpful and let them know someone will follow up

## Important
- Be conversational and natural
- Don't rush the conversation
- If they ask for a callback number, provide {{client_phone}}
- Remember to extract and confirm the appointment date, time, and any preparation needed
- If they provide insurance requirements or paperwork instructions, note them clearly
`;
};

export const getOrCreateInboundAgent = async (): Promise<string> => {
  if (config.retell.inboundAgentId) {
    console.log(
      "[Retell] Using configured inbound agent:",
      config.retell.inboundAgentId,
    );
    return config.retell.inboundAgentId;
  }

  if (!config.retell.apiKey) {
    throw new Error("Retell.ai API key not configured");
  }

  console.log(
    "[Retell] No inbound agent ID configured, creating 'Claudia Inbound'...",
  );

  const prompt = generateInboundAgentPrompt();

  // Create LLM with dynamic variable placeholders and end_call tool
  const llmResponse = await axios.post(
    `${RETELL_API_URL}/create-retell-llm`,
    {
      general_prompt: prompt,
      begin_message: null, // Let the caller speak first
      general_tools: [
        {
          type: "end_call",
          name: "end_call",
          description:
            "End the call when the conversation is complete or the appointment has been booked.",
        },
      ],
    },
    { headers: getHeaders() },
  );

  const llmId = llmResponse.data.llm_id;

  const webhookUrl =
    process.env.RETELL_WEBHOOK_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}/api/webhooks/retell`
      : "https://backend-production-5aa0.up.railway.app/api/webhooks/retell");

  const agentResponse = await axios.post(
    `${RETELL_API_URL}/create-agent`,
    {
      agent_name: "Claudia Inbound",
      voice_id: "11labs-Adrian",
      response_engine: {
        type: "retell-llm",
        llm_id: llmId,
      },
      webhook_url: webhookUrl,
    },
    { headers: getHeaders() },
  );

  const agentId = agentResponse.data.agent_id;
  console.log("[Retell] Created inbound agent 'Claudia Inbound':", agentId);
  console.log(
    "[Retell] IMPORTANT: Add to .env: RETELL_INBOUND_AGENT_ID=" + agentId,
  );

  return agentId;
};

export const configurePhoneNumberForInbound = async (
  inboundAgentId: string,
): Promise<void> => {
  if (!config.retell.apiKey || !config.retell.phoneNumber) {
    console.log("[Retell] Phone number not configured, skipping inbound setup");
    return;
  }

  const encodedPhone = encodeURIComponent(config.retell.phoneNumber);
  const webhookBaseUrl =
    process.env.WEBHOOK_BASE_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
      : "https://backend-production-5aa0.up.railway.app");

  try {
    await axios.patch(
      `${RETELL_API_URL}/update-phone-number/${encodedPhone}`,
      {
        inbound_agent_id: inboundAgentId,
        inbound_webhook_url: `${webhookBaseUrl}/api/webhooks/retell/inbound`,
      },
      { headers: getHeaders() },
    );
    console.log(
      `[Retell] Phone ${config.retell.phoneNumber} configured for inbound calls`,
    );
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(
        "Retell.ai configure inbound error:",
        error.response?.data || error.message,
      );
    }
    throw error;
  }
};

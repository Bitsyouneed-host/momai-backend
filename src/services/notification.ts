import * as admin from "firebase-admin";
import config from "../config/env";
import { IUser } from "../models/User";
import { IAppointment } from "../models/Appointment";
import { IAppointmentRequest } from "../models/AppointmentRequest";

let fcmInitialized = false;

interface PushResult {
  success: boolean;
  error?: string;
  messageId?: string;
  shouldRemoveToken?: boolean;
}

interface MulticastResult {
  success: boolean;
  error?: string;
  successCount?: number;
  failureCount?: number;
  failedTokens?: string[];
}

// Initialize Firebase Admin (iOS + Android)
export const initializeFCM = (): boolean => {
  if (fcmInitialized) return true;

  try {
    // Check if Firebase is already initialized
    if (admin.apps.length === 0) {
      // Initialize with service account JSON from environment
      if (process.env.FIREBASE_SERVICE_ACCOUNT) {
        const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
        });
        console.log("✅ Firebase Admin (FCM) initialized from service account");
        fcmInitialized = true;
      } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        // Initialize with service account file path
        admin.initializeApp({
          credential: admin.credential.applicationDefault(),
        });
        console.log(
          "✅ Firebase Admin (FCM) initialized from credentials file",
        );
        fcmInitialized = true;
      } else {
        console.warn(
          "⚠️  Firebase credentials not configured - push notifications disabled",
        );
        return false;
      }
    } else {
      fcmInitialized = true;
    }
  } catch (error) {
    console.error("❌ Firebase Admin initialization error:", error);
    return false;
  }

  return fcmInitialized;
};

interface PushOptions {
  token: string;
  platform: "ios" | "android";
  title: string;
  body: string;
  data?: Record<string, any>;
}

// Send push notification to a single device
export const sendPushNotification = async ({
  token,
  platform,
  title,
  body,
  data = {},
}: PushOptions): Promise<PushResult> => {
  return sendFCMNotification(token, title, body, data);
};

// Send FCM notification (iOS + Android)
const sendFCMNotification = async (
  token: string,
  title: string,
  body: string,
  data: Record<string, any> = {},
): Promise<PushResult> => {
  if (!initializeFCM()) {
    return { success: false, error: "FCM not configured" };
  }

  try {
    // Convert all data values to strings (FCM requirement)
    const stringData: Record<string, string> = {};
    Object.keys(data).forEach((key) => {
      stringData[key] =
        typeof data[key] === "string" ? data[key] : JSON.stringify(data[key]);
    });

    const message: admin.messaging.Message = {
      token,
      notification: {
        title,
        body,
      },
      data: stringData,
      android: {
        priority: "high",
        notification: {
          channelId: "mom_ai_main",
          color: "#89CFF0", // Baby blue
          sound: "default",
          priority: "high" as const,
        },
      },
      apns: {
        headers: {
          "apns-priority": "10",
        },
        payload: {
          aps: {
            sound: "default",
            badge: 1,
          },
        },
      },
    };

    const messageId = await admin.messaging().send(message);

    return {
      success: true,
      messageId,
    };
  } catch (error: any) {
    console.error("FCM push notification error:", error);

    // Check if token is invalid
    const shouldRemoveToken =
      error.code === "messaging/invalid-registration-token" ||
      error.code === "messaging/registration-token-not-registered";

    return {
      success: false,
      error: error.message || "Unknown error",
      shouldRemoveToken,
    };
  }
};

// Send multicast notification to multiple devices
export const sendMulticastNotification = async (
  deviceTokens: Array<{ token: string; platform: "ios" | "android" }>,
  title: string,
  body: string,
  data: Record<string, any> = {},
): Promise<MulticastResult> => {
  if (deviceTokens.length === 0) {
    return { success: false, error: "No device tokens provided" };
  }

  const tokens = deviceTokens.map((dt) => dt.token);
  return sendFCMMulticast(tokens, title, body, data);
};

// Send FCM multicast (iOS + Android)
const sendFCMMulticast = async (
  tokens: string[],
  title: string,
  body: string,
  data: Record<string, any> = {},
): Promise<MulticastResult> => {
  if (!initializeFCM() || tokens.length === 0) {
    return { success: false, error: "FCM not configured or no tokens" };
  }

  try {
    // Convert all data values to strings (FCM requirement)
    const stringData: Record<string, string> = {};
    Object.keys(data).forEach((key) => {
      stringData[key] =
        typeof data[key] === "string" ? data[key] : JSON.stringify(data[key]);
    });

    const message: admin.messaging.MulticastMessage = {
      tokens,
      notification: {
        title,
        body,
      },
      data: stringData,
      android: {
        priority: "high",
        notification: {
          channelId: "mom_ai_main",
          color: "#89CFF0", // Baby blue
          sound: "default",
          priority: "high" as const,
        },
      },
      apns: {
        headers: {
          "apns-priority": "10",
        },
        payload: {
          aps: {
            sound: "default",
            badge: 1,
          },
        },
      },
    };

    const response = await admin.messaging().sendEachForMulticast(message);

    const failedTokens: string[] = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const error = resp.error;
        if (
          error?.code === "messaging/invalid-registration-token" ||
          error?.code === "messaging/registration-token-not-registered"
        ) {
          failedTokens.push(tokens[idx]);
        }
      }
    });

    return {
      success: true,
      successCount: response.successCount,
      failureCount: response.failureCount,
      failedTokens,
    };
  } catch (error) {
    console.error("FCM multicast notification error:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
};

// Send appointment reminder to user
export const sendAppointmentReminder = async (
  user: IUser,
  appointment: IAppointment,
  minutesBefore: number,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  if (!user.notificationSettings?.pushEnabled) {
    return { success: false, error: "Push notifications disabled" };
  }

  let timeText: string;
  if (minutesBefore < 60) {
    timeText = `${minutesBefore} minutes`;
  } else if (minutesBefore < 1440) {
    const hours = Math.round(minutesBefore / 60);
    timeText = `${hours} hour${hours > 1 ? "s" : ""}`;
  } else {
    const days = Math.round(minutesBefore / 1440);
    timeText = `${days} day${days > 1 ? "s" : ""}`;
  }

  const title = "Appointment Reminder";
  const body = `${appointment.title} in ${timeText}`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "appointment_reminder",
    appointmentId: appointment._id.toString(),
    startTime: appointment.startTime.toISOString(),
  });
};

// Send booking success notification
export const sendBookingSuccessNotification = async (
  user: IUser,
  appointment: IAppointment,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Appointment Booked!";
  const body = `Your ${appointment.title} has been confirmed for ${appointment.startTime.toLocaleDateString(
    "en-US",
    {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    },
  )}`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "booking_success",
    appointmentId: appointment._id.toString(),
  });
};

// Send booking failure notification
export const sendBookingFailureNotification = async (
  user: IUser,
  bookingRequest: IAppointmentRequest,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Booking Failed";
  const body = `Could not book appointment with ${
    bookingRequest.providerName || "provider"
  }. ${bookingRequest.resultNotes || "Please try again or call directly."}`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "booking_failed",
    bookingRequestId: bookingRequest._id.toString(),
  });
};

// MARK: - Login/Security Notifications

export interface LoginNotificationData {
  deviceName?: string;
  deviceType?: string;
  ipAddress?: string;
  location?: string;
}

export const sendNewLoginNotification = async (
  user: IUser,
  loginData: LoginNotificationData,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "New Login Detected";
  const deviceInfo =
    loginData.deviceName || loginData.deviceType || "Unknown device";
  const locationInfo = loginData.location ? ` from ${loginData.location}` : "";
  const body = `Your account was accessed on ${deviceInfo}${locationInfo}. If this wasn't you, secure your account immediately.`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "new_login",
    deviceName: loginData.deviceName,
    deviceType: loginData.deviceType,
    ipAddress: loginData.ipAddress,
    location: loginData.location,
    loginTime: new Date().toISOString(),
  });
};

export const sendLoginFromNewDeviceNotification = async (
  user: IUser,
  loginData: LoginNotificationData,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Login from New Device";
  const deviceInfo =
    loginData.deviceName || loginData.deviceType || "a new device";
  const body = `Your account was accessed from ${deviceInfo}. If this wasn't you, change your password immediately.`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "login_new_device",
    deviceName: loginData.deviceName,
    deviceType: loginData.deviceType,
    ipAddress: loginData.ipAddress,
    location: loginData.location,
    loginTime: new Date().toISOString(),
  });
};

export const sendWalletConnectedNotification = async (
  user: IUser,
  walletAddress: string,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const shortAddress = `${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`;
  const title = "Wallet Connected";
  const body = `Wallet ${shortAddress} has been linked to your account.`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "wallet_connected",
    walletAddress,
  });
};

// MARK: - Token Notifications

export const sendTokenReceivedNotification = async (
  user: IUser,
  amount: number,
  txHash?: string,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Tokens Received";
  const body = `You received ${amount} MOMAI token${amount > 1 ? "s" : ""}!`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "token_received",
    tokenAmount: amount,
    txHash,
  });
};

export const sendTokenRefundedNotification = async (
  user: IUser,
  amount: number,
  reason: string,
  txHash?: string,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Token Refunded";
  const body = `${amount} MOMAI token${amount > 1 ? "s" : ""} refunded: ${reason}`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "token_refunded",
    tokenAmount: amount,
    reason,
    txHash,
  });
};

export const sendLowTokenBalanceNotification = async (
  user: IUser,
  balance: number,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Low Token Balance";
  const body = `You have ${balance} MOMAI token${balance > 1 ? "s" : ""} remaining. Top up to keep booking!`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "token_low_balance",
    tokenAmount: balance,
  });
};

// MARK: - Booking Status Notifications

export const sendBookingInProgressNotification = async (
  user: IUser,
  providerName: string,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "Booking In Progress";
  const body = `Claudia is calling ${providerName} to book your appointment...`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "booking_in_progress",
    providerName,
  });
};

export const sendBookingNoAnswerNotification = async (
  user: IUser,
  providerName: string,
  willRetry: boolean,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const title = "No Answer";
  const body = willRetry
    ? `${providerName} didn't answer. We'll try again soon.`
    : `${providerName} didn't answer after multiple attempts.`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "booking_no_answer",
    providerName,
    willRetry,
  });
};

export const sendBookingFailureWithOptionsNotification = async (
  user: IUser,
  bookingRequest: IAppointmentRequest,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  const providerName = bookingRequest.providerName || "the provider";
  const title = "Booking Needs Your Attention";
  const body = `Could not complete booking with ${providerName}. Your token is still reserved. Tap to retry, try a different provider, or cancel for a refund.`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "booking_failed_needs_action",
    bookingRequestId: bookingRequest._id.toString(),
    providerName,
    tokenEscrowed: bookingRequest.tokenEscrowed,
    actions: ["retry", "new_provider", "cancel"],
  });
};

export const sendProviderCallbackNotification = async (
  user: IUser,
  providerName: string,
): Promise<MulticastResult> => {
  if (!user.deviceTokens || user.deviceTokens.length === 0) {
    return { success: false, error: "No device tokens" };
  }

  if (!user.notificationSettings?.pushEnabled) {
    return { success: false, error: "Push notifications disabled" };
  }

  const title = "Provider Calling Back!";
  const body = `${providerName} is returning your call. Claudia is handling it now.`;

  return await sendMulticastNotification(user.deviceTokens, title, body, {
    type: "provider_callback",
    providerName,
  });
};

// Shutdown notification services
export const shutdown = (): void => {
  // Firebase Admin doesn't need explicit shutdown
};

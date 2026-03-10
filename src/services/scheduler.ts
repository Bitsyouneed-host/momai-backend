import cron, { ScheduledTask } from "node-cron";
import Appointment from "../models/Appointment";
import AppointmentRequest, {
  IAppointmentRequest,
} from "../models/AppointmentRequest";
import Provider, { IProvider } from "../models/Provider";
import User, { IUser } from "../models/User";
import * as notificationService from "./notification";
import * as twilioService from "./twilio";
import * as retellService from "./retell";

export const processReminders = async (): Promise<void> => {
  try {
    const now = new Date();

    const appointments = await Appointment.find({
      status: { $in: ["scheduled", "confirmed"] },
      startTime: { $gt: now },
      "reminders.sent": false,
    }).populate("user");

    for (const appointment of appointments) {
      for (const reminder of appointment.reminders) {
        if (reminder.sent) continue;

        const reminderTime = new Date(appointment.startTime);
        reminderTime.setMinutes(
          reminderTime.getMinutes() - reminder.minutesBefore,
        );

        if (
          now >= reminderTime &&
          now < new Date(reminderTime.getTime() + 60000)
        ) {
          console.log(`Sending reminder for appointment ${appointment._id}`);

          try {
            const user = await User.findById(appointment.user);

            if (user && reminder.type === "push") {
              await notificationService.sendAppointmentReminder(
                user,
                appointment,
                reminder.minutesBefore,
              );
            }

            reminder.sent = true;
            reminder.sentAt = now;
          } catch (error) {
            console.error(
              `Error sending reminder for ${appointment._id}:`,
              error,
            );
          }
        }
      }

      await appointment.save();
    }
  } catch (error) {
    console.error("Process reminders error:", error);
  }
};

export const processScheduledBookings = async (): Promise<void> => {
  try {
    const now = new Date();

    // Find pending requests that are scheduled for now or earlier
    const requests = await AppointmentRequest.find({
      status: "pending",
      scheduledFor: { $lte: now },
    }).populate("user");

    for (const request of requests) {
      console.log(`Processing scheduled booking request ${request._id}`);

      try {
        // Get provider if linked
        let provider: IProvider | null = null;
        if (request.provider) {
          provider = await Provider.findById(request.provider);
        }

        // Get user
        const user = request.user as unknown as IUser;
        if (!user) {
          console.error(`No user found for request ${request._id}`);
          continue;
        }

        // Initiate the booking call
        await initiateScheduledBooking(request, provider, user);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : "Unknown error";
        console.error(
          `Error processing scheduled booking ${request._id}:`,
          errMsg,
        );

        const currentAttempts = request.attempts?.length || 0;
        const maxAttempts = request.maxAttempts || 3;

        if (currentAttempts < maxAttempts) {
          // Schedule retry with exponential backoff: 2min, 5min, 10min
          const backoffMinutes = [2, 5, 10][Math.min(currentAttempts, 2)];
          const retryAt = new Date(Date.now() + backoffMinutes * 60 * 1000);
          console.log(
            `[Scheduler] Scheduling retry for ${request._id} at ${retryAt.toISOString()} (attempt ${currentAttempts + 1}/${maxAttempts})`,
          );

          request.status = "pending";
          request.scheduledFor = retryAt;
          request.resultNotes = `Attempt ${currentAttempts + 1} failed: ${errMsg}. Retrying in ${backoffMinutes} minutes.`;
          request.attempts.push({
            attemptedAt: new Date(),
            method: request.contactMethod,
            status: "error",
            notes: `Attempt ${currentAttempts + 1} failed: ${errMsg}`,
          });
          await request.save();
        } else {
          // All retries exhausted — mark as failed
          console.log(
            `[Scheduler] Max attempts (${maxAttempts}) exhausted for ${request._id}. Marking as failed.`,
          );
          request.status = "failed";
          request.completedAt = new Date();
          request.resultNotes = `Booking failed after ${maxAttempts} attempts: ${errMsg}`;
          request.attempts.push({
            attemptedAt: new Date(),
            method: request.contactMethod,
            status: "error",
            notes: `Final attempt failed: ${errMsg}`,
          });
          await request.save();
        }
      }
    }
  } catch (error) {
    console.error("Process scheduled bookings error:", error);
  }
};

async function initiateScheduledBooking(
  bookingRequest: IAppointmentRequest,
  provider: IProvider | null,
  user: IUser,
): Promise<void> {
  // Clear scheduledFor so it doesn't get re-picked by the scheduler
  bookingRequest.scheduledFor = undefined;
  bookingRequest.status = "in-progress";

  const attempt: {
    attemptedAt: Date;
    method: "call" | "sms";
    service?: "twilio" | "retell";
    callId?: string;
    status?: string;
    notes?: string;
  } = {
    attemptedAt: new Date(),
    method: bookingRequest.contactMethod,
  };

  let result;

  if (bookingRequest.contactMethod === "sms") {
    attempt.service = "twilio";
    result = await twilioService.sendBookingRequest(bookingRequest, provider);
    attempt.callId = result.messageId;
    attempt.status = result.status;
    bookingRequest.aiService = "twilio";
    bookingRequest.aiCallId = result.messageId;
  } else {
    // Use Retell.ai for AI phone calls
    attempt.service = "retell";
    result = await retellService.sendBookingRequest(
      bookingRequest,
      provider,
      user,
    );
    attempt.callId = result.callId;
    attempt.status = result.status;
    bookingRequest.aiService = "retell";
    bookingRequest.aiCallId = result.callId;
  }

  bookingRequest.attempts.push(attempt);
  await bookingRequest.save();

  console.log(
    `Successfully initiated scheduled booking ${bookingRequest._id}`,
  );
}

export const cleanupStuckBookings = async (): Promise<void> => {
  try {
    const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);

    // Find bookings stuck in "in-progress" or "calling" for more than 4 hours
    const stuckRequests = await AppointmentRequest.find({
      status: { $in: ["in-progress", "calling"] },
      updatedAt: { $lt: fourHoursAgo },
    });

    for (const request of stuckRequests) {
      console.log(
        `[Scheduler] Cleaning up stuck booking ${request._id} (status: ${request.status}, last updated: ${request.updatedAt})`,
      );

      request.status = "failed";
      request.resultNotes = `Booking timed out — stuck in "${request.status}" for over 4 hours without a webhook response`;
      request.completedAt = new Date();
      request.attempts.push({
        attemptedAt: new Date(),
        method: request.contactMethod,
        status: "timeout",
        notes: "Automatically failed after 4h timeout",
      });
      await request.save();

      // Refund token for timed-out bookings
      try {
        const { refundTokenForBooking } = await import("../services/momaiToken");
        const { getUserWalletAddress, getUserWalletChain } = await import("../utils/wallet");
        const Transaction = (await import("../models/Transaction")).default;

        if (request.tokenEscrowed && !request.tokenRefunded) {
          const user = await User.findById(request.user);
          if (user) {
            const walletAddress = getUserWalletAddress(user);
            const walletChain = getUserWalletChain(user);

            if (walletAddress) {
              const result = await refundTokenForBooking(
                walletAddress,
                request._id.toString(),
                walletChain,
              );
              if (result.success && result.txHash) {
                request.tokenRefunded = true;
                request.tokenRefundTxHash = result.txHash;
                await request.save();

                await Transaction.create({
                  userId: user._id,
                  walletAddress,
                  type: "token_receive",
                  tokenAmount: 1,
                  txHash: result.txHash,
                  chain: walletChain,
                  status: "confirmed",
                  reason: "booking_refund",
                  description: `Token refunded for timed-out booking ${request._id}`,
                });

                console.log(`[Scheduler] Token refunded for stuck booking ${request._id}`);
              }
            }
          }
        }
      } catch (refundErr) {
        console.error(`[Scheduler] Error refunding token for stuck booking ${request._id}:`, refundErr);
      }
    }

    if (stuckRequests.length > 0) {
      console.log(`[Scheduler] Cleaned up ${stuckRequests.length} stuck bookings`);
    }
  } catch (error) {
    console.error("Cleanup stuck bookings error:", error);
  }
};

export const cleanupOldRequests = async (): Promise<void> => {
  try {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const result = await AppointmentRequest.deleteMany({
      status: { $in: ["success", "failed", "cancelled"] },
      completedAt: { $lt: thirtyDaysAgo },
    });

    console.log(`Cleaned up ${result.deletedCount} old booking requests`);
  } catch (error) {
    console.error("Cleanup error:", error);
  }
};

export const updateAppointmentStatuses = async (): Promise<void> => {
  try {
    const now = new Date();

    const result = await Appointment.updateMany(
      {
        status: { $in: ["scheduled", "confirmed"] },
        endTime: { $lt: now },
      },
      {
        $set: { status: "completed" },
      },
    );

    if (result.modifiedCount > 0) {
      console.log(`Updated ${result.modifiedCount} appointments to completed`);
    }
  } catch (error) {
    console.error("Update appointment statuses error:", error);
  }
};

export const startScheduler = (): void => {
  console.log("Starting scheduler...");

  cron.schedule("* * * * *", () => {
    processReminders();
  });

  cron.schedule("* * * * *", () => {
    processScheduledBookings();
  });

  cron.schedule("0 * * * *", () => {
    updateAppointmentStatuses();
  });

  // Every 30 minutes: clean up bookings stuck in "in-progress"/"calling" for 4+ hours
  cron.schedule("*/30 * * * *", () => {
    cleanupStuckBookings();
  });

  cron.schedule("0 3 * * *", () => {
    cleanupOldRequests();
  });

  console.log("Scheduler started");
};

export const stopScheduler = (): void => {
  const tasks = cron.getTasks();
  tasks.forEach((task: ScheduledTask) => task.stop());
  console.log("Scheduler stopped");
};

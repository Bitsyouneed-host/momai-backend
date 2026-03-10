import express, { Request, Response } from "express";
import { body, param, query } from "express-validator";
import Appointment, { IAppointment, IRecurrence } from "../models/Appointment";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";
import { Types } from "mongoose";
import User from "../models/User";
import {
  deductToken,
  hasTokens,
  getTokenBalance,
  isTokenConfigured,
} from "../services/momaiToken";

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  [
    query("startDate").optional().isISO8601(),
    query("endDate").optional().isISO8601(),
    query("status")
      .optional()
      .isIn(["scheduled", "confirmed", "completed", "cancelled", "no-show"]),
    query("category").optional().isMongoId(),
    query("provider").optional().isMongoId(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { startDate, endDate, status, category, provider } = req.query;

      const filter: Record<string, unknown> = { user: req.userId };

      if (startDate || endDate) {
        filter.startTime = {};
        if (startDate)
          (filter.startTime as Record<string, Date>).$gte = new Date(
            startDate as string,
          );
        if (endDate)
          (filter.startTime as Record<string, Date>).$lte = new Date(
            endDate as string,
          );
      }

      if (status) filter.status = status;
      if (category) filter.category = category;
      if (provider) filter.provider = provider;

      const appointments = await Appointment.find(filter)
        .populate("provider", "name phone businessType")
        .populate("category", "name color")
        .sort({ startTime: 1 });

      res.json({
        success: true,
        data: { appointments },
      });
    } catch (error) {
      console.error("Get appointments error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching appointments",
      });
    }
  },
);

router.get(
  "/:id",
  [param("id").isMongoId().withMessage("Invalid appointment ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const appointment = await Appointment.findOne({
        _id: req.params.id,
        user: req.userId,
      })
        .populate("provider", "name phone businessType address")
        .populate("category", "name color");

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
        return;
      }

      res.json({
        success: true,
        data: { appointment },
      });
    } catch (error) {
      console.error("Get appointment error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching appointment",
      });
    }
  },
);

router.post(
  "/",
  [
    body("title").trim().notEmpty().withMessage("Title is required"),
    body("startTime").isISO8601().withMessage("Valid start time is required"),
    body("endTime").isISO8601().withMessage("Valid end time is required"),
    body("provider").optional().isMongoId(),
    body("category").optional().isMongoId(),
    body("isAllDay").optional().isBoolean(),
    body("isRecurring").optional().isBoolean(),
    body("status")
      .optional()
      .isIn(["scheduled", "confirmed", "completed", "cancelled", "no-show"]),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        title,
        description,
        provider,
        providerName,
        providerPhone,
        providerAddress,
        category,
        startTime,
        endTime,
        isAllDay,
        timezone,
        isRecurring,
        recurrence,
        status,
        notes,
      } = req.body;

      if (new Date(endTime) <= new Date(startTime)) {
        res.status(400).json({
          success: false,
          message: "End time must be after start time",
        });
        return;
      }

      const appointment = new Appointment({
        user: req.userId,
        title,
        description,
        provider,
        providerName,
        providerPhone,
        providerAddress,
        category,
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        isAllDay,
        timezone,
        isRecurring,
        recurrence,
        status,
        notes,
        reminders: req.user!.notificationSettings.reminderTimes.map(
          (minutes) => ({
            minutesBefore: minutes,
            type: "push" as const,
          }),
        ),
      });

      await appointment.save();

      if (isRecurring && recurrence) {
        await createRecurringAppointments(appointment, recurrence);
      }

      await appointment.populate("provider", "name phone businessType");
      await appointment.populate("category", "name color");

      res.status(201).json({
        success: true,
        message: "Appointment created",
        data: { appointment },
      });
    } catch (error) {
      console.error("Create appointment error:", error);
      res.status(500).json({
        success: false,
        message: "Error creating appointment",
      });
    }
  },
);

router.put(
  "/:id",
  [
    param("id").isMongoId().withMessage("Invalid appointment ID"),
    body("title")
      .optional()
      .trim()
      .notEmpty()
      .withMessage("Title cannot be empty"),
    body("startTime").optional().isISO8601(),
    body("endTime").optional().isISO8601(),
    body("status")
      .optional()
      .isIn(["scheduled", "confirmed", "completed", "cancelled", "no-show"]),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const appointment = await Appointment.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
        return;
      }

      // Check if this is a reschedule (date/time change)
      const isReschedule =
        req.body.startTime &&
        new Date(req.body.startTime).getTime() !==
          appointment.startTime.getTime();

      // If rescheduling, check and deduct token
      if (isReschedule && isTokenConfigured()) {
        const user = await User.findById(req.userId);
        const walletAddress = user?.subscription?.walletAddress;

        if (walletAddress) {
          const tokenBalance = await getTokenBalance(walletAddress);
          if (tokenBalance <= 0) {
            res.status(403).json({
              success: false,
              message:
                "You have no MOMAI tokens remaining. Please purchase more tokens to reschedule appointments.",
              data: { tokensRemaining: 0 },
            });
            return;
          }

          // Deduct 1 token for rescheduling
          const tokenResult = await deductToken(walletAddress, "reschedule");
          if (!tokenResult.success) {
            console.error(
              `Failed to deduct token for reschedule: ${tokenResult.error}`,
            );
          }
        }
      }

      const allowedFields = [
        "title",
        "description",
        "provider",
        "providerName",
        "providerPhone",
        "providerAddress",
        "category",
        "startTime",
        "endTime",
        "isAllDay",
        "timezone",
        "status",
        "notes",
      ];

      allowedFields.forEach((field) => {
        if (req.body[field] !== undefined) {
          if (field === "startTime" || field === "endTime") {
            (appointment as unknown as Record<string, unknown>)[field] =
              new Date(req.body[field]);
          } else {
            (appointment as unknown as Record<string, unknown>)[field] =
              req.body[field];
          }
        }
      });

      if (appointment.endTime <= appointment.startTime) {
        res.status(400).json({
          success: false,
          message: "End time must be after start time",
        });
        return;
      }

      await appointment.save();
      await appointment.populate("provider", "name phone businessType");
      await appointment.populate("category", "name color");

      res.json({
        success: true,
        message: "Appointment updated",
        data: { appointment },
      });
    } catch (error) {
      console.error("Update appointment error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating appointment",
      });
    }
  },
);

router.patch(
  "/:id/cancel",
  [param("id").isMongoId().withMessage("Invalid appointment ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const appointment = await Appointment.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
        return;
      }

      // Check if token system is configured and deduct token
      if (isTokenConfigured()) {
        const user = await User.findById(req.userId);
        const walletAddress = user?.subscription?.walletAddress;

        if (walletAddress) {
          const tokenBalance = await getTokenBalance(walletAddress);
          if (tokenBalance <= 0) {
            res.status(403).json({
              success: false,
              message:
                "You have no MOMAI tokens remaining. Please purchase more tokens to cancel appointments.",
              data: { tokensRemaining: 0 },
            });
            return;
          }

          // Deduct 1 token for cancellation
          const tokenResult = await deductToken(walletAddress, "cancel");
          if (!tokenResult.success) {
            console.error(
              `Failed to deduct token for cancel: ${tokenResult.error}`,
            );
          }
        }
      }

      appointment.status = "cancelled";
      await appointment.save();

      res.json({
        success: true,
        message: "Appointment cancelled",
        data: { appointment },
      });
    } catch (error) {
      console.error("Cancel appointment error:", error);
      res.status(500).json({
        success: false,
        message: "Error cancelling appointment",
      });
    }
  },
);

router.post(
  "/:id/invite",
  [
    param("id").isMongoId().withMessage("Invalid appointment ID"),
    body("email").isEmail().withMessage("Valid email is required"),
    body("name").optional().trim(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, name } = req.body;

      const appointment = await Appointment.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
        return;
      }

      const existingInvite = appointment.invitees.find(
        (inv) => inv.email === email,
      );
      if (existingInvite) {
        res.status(400).json({
          success: false,
          message: "This person is already invited",
        });
        return;
      }

      appointment.invitees.push({ email, name, status: "pending" });
      await appointment.save();

      res.json({
        success: true,
        message: "Invitation sent",
        data: { appointment },
      });
    } catch (error) {
      console.error("Invite error:", error);
      res.status(500).json({
        success: false,
        message: "Error sending invitation",
      });
    }
  },
);

router.delete(
  "/:id/invite/:email",
  [
    param("id").isMongoId().withMessage("Invalid appointment ID"),
    param("email").isEmail().withMessage("Valid email is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const appointment = await Appointment.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
        return;
      }

      appointment.invitees = appointment.invitees.filter(
        (inv) => inv.email !== req.params.email,
      );
      await appointment.save();

      res.json({
        success: true,
        message: "Invitation removed",
      });
    } catch (error) {
      console.error("Remove invite error:", error);
      res.status(500).json({
        success: false,
        message: "Error removing invitation",
      });
    }
  },
);

router.delete(
  "/:id",
  [
    param("id").isMongoId().withMessage("Invalid appointment ID"),
    query("deleteAll").optional().isBoolean(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { deleteAll } = req.query;

      const appointment = await Appointment.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
        return;
      }

      if (deleteAll === "true" && appointment.isRecurring) {
        await Appointment.deleteMany({
          $or: [
            { _id: appointment._id },
            { parentAppointment: appointment._id },
          ],
        });
      } else {
        await appointment.deleteOne();
      }

      res.json({
        success: true,
        message: "Appointment deleted",
      });
    } catch (error) {
      console.error("Delete appointment error:", error);
      res.status(500).json({
        success: false,
        message: "Error deleting appointment",
      });
    }
  },
);

async function createRecurringAppointments(
  parentAppointment: IAppointment,
  recurrence: IRecurrence,
): Promise<IAppointment[]> {
  const { frequency, interval = 1, endDate, count } = recurrence;
  const appointments: IAppointment[] = [];
  const currentDate = new Date(parentAppointment.startTime);
  let occurrences = 0;
  const maxOccurrences = count || 52;

  const duration =
    parentAppointment.endTime.getTime() - parentAppointment.startTime.getTime();

  while (occurrences < maxOccurrences) {
    switch (frequency) {
      case "daily":
        currentDate.setDate(currentDate.getDate() + interval);
        break;
      case "weekly":
        currentDate.setDate(currentDate.getDate() + 7 * interval);
        break;
      case "biweekly":
        currentDate.setDate(currentDate.getDate() + 14);
        break;
      case "monthly":
        currentDate.setMonth(currentDate.getMonth() + interval);
        break;
      case "yearly":
        currentDate.setFullYear(currentDate.getFullYear() + interval);
        break;
    }

    if (endDate && currentDate > new Date(endDate)) {
      break;
    }

    const childAppointment = new Appointment({
      user: parentAppointment.user,
      title: parentAppointment.title,
      description: parentAppointment.description,
      provider: parentAppointment.provider,
      providerName: parentAppointment.providerName,
      providerPhone: parentAppointment.providerPhone,
      providerAddress: parentAppointment.providerAddress,
      category: parentAppointment.category,
      startTime: new Date(currentDate),
      endTime: new Date(currentDate.getTime() + duration),
      isAllDay: parentAppointment.isAllDay,
      timezone: parentAppointment.timezone,
      isRecurring: true,
      parentAppointment: parentAppointment._id as Types.ObjectId,
      reminders: parentAppointment.reminders,
    });

    appointments.push(childAppointment);
    occurrences++;
  }

  if (appointments.length > 0) {
    await Appointment.insertMany(appointments);
  }

  return appointments;
}

export default router;

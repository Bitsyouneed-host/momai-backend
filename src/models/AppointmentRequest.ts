import mongoose, { Document, Schema, Model, Types } from "mongoose";

export interface IPreferredDate {
  date: Date;
  timePreference: "morning" | "afternoon" | "evening" | "any";
  specificTime?: string;
}

export interface IAttempt {
  attemptedAt: Date;
  method: "call" | "sms";
  service?: "twilio" | "retell";
  callId?: string;
  status?: string;
  notes?: string;
}

export type AppointmentRequestStatus =
  | "pending"
  | "in-progress"
  | "calling"
  | "success"
  | "failed"
  | "completed"
  | "cancelled"
  | "no-answer"
  | "voicemail"
  | "callback";

export interface ICallOutcome {
  success: boolean;
  appointmentDate?: string;
  appointmentTime?: string;
  notes?: string;
}

export interface ITranscriptEntry {
  role: "ai" | "human";
  text: string;
}

export interface IBusinessHours {
  weekdayText?: string[];
  isOpenNow?: boolean;
  nextOpenTime?: Date;
}

export interface IAppointmentRequest extends Document {
  user: Types.ObjectId;
  provider?: Types.ObjectId;
  providerName?: string;
  providerPhone: string;
  requestDetails: string;
  preferredDates: IPreferredDate[];
  serviceType?: string;
  estimatedDuration: number;
  contactMethod: "call" | "sms";
  status: AppointmentRequestStatus;
  aiService?: "twilio" | "retell";
  aiCallId?: string;
  aiTranscript?: string;
  callSid?: string;
  transcript?: ITranscriptEntry[];
  outcome?: ICallOutcome;
  bookedAppointment?: Types.ObjectId;
  resultNotes?: string;
  attempts: IAttempt[];
  maxAttempts: number;
  scheduledFor?: Date;
  completedAt?: Date;
  businessHours?: IBusinessHours;
  isMomMe?: boolean;
  // Token escrow tracking for initial booking
  tokenEscrowed?: boolean;
  tokenEscrowTxHash?: string;
  tokenRefunded?: boolean;
  tokenRefundTxHash?: string;
  // Token escrow tracking for cancel/reschedule of successful bookings
  cancelEscrowed?: boolean;
  cancelEscrowTxHash?: string;
  rescheduleEscrowed?: boolean;
  rescheduleEscrowTxHash?: string;
  createdAt: Date;
  updatedAt: Date;
}

interface IAppointmentRequestModel extends Model<IAppointmentRequest> {}

const appointmentRequestSchema = new Schema<IAppointmentRequest>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    provider: {
      type: Schema.Types.ObjectId,
      ref: "Provider",
    },
    providerName: {
      type: String,
      trim: true,
    },
    providerPhone: {
      type: String,
      required: [true, "Provider phone is required"],
      trim: true,
    },
    requestDetails: {
      type: String,
      required: [true, "Request details are required"],
      trim: true,
    },
    preferredDates: [
      {
        date: Date,
        timePreference: {
          type: String,
          enum: ["morning", "afternoon", "evening", "any"],
          default: "any",
        },
        specificTime: String,
      },
    ],
    serviceType: {
      type: String,
      trim: true,
    },
    estimatedDuration: {
      type: Number,
      default: 60,
    },
    contactMethod: {
      type: String,
      enum: ["call", "sms"],
      required: true,
    },
    status: {
      type: String,
      enum: [
        "pending",
        "in-progress",
        "calling",
        "success",
        "failed",
        "completed",
        "cancelled",
        "no-answer",
        "voicemail",
        "callback",
      ],
      default: "pending",
    },
    aiService: {
      type: String,
      enum: ["twilio", "retell"],
    },
    aiCallId: String,
    aiTranscript: String,
    callSid: String,
    transcript: [
      {
        role: {
          type: String,
          enum: ["ai", "human"],
        },
        text: String,
      },
    ],
    outcome: {
      success: Boolean,
      appointmentDate: String,
      appointmentTime: String,
      notes: String,
    },
    bookedAppointment: {
      type: Schema.Types.ObjectId,
      ref: "Appointment",
    },
    resultNotes: {
      type: String,
      trim: true,
    },
    attempts: [
      {
        attemptedAt: Date,
        method: {
          type: String,
          enum: ["call", "sms"],
        },
        service: {
          type: String,
          enum: ["twilio", "retell"],
        },
        callId: String,
        status: String,
        notes: String,
      },
    ],
    maxAttempts: {
      type: Number,
      default: 3,
    },
    scheduledFor: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
    businessHours: {
      weekdayText: [String],
      isOpenNow: Boolean,
      nextOpenTime: Date,
    },
    isMomMe: {
      type: Boolean,
      default: false,
    },
    // Token escrow tracking for initial booking
    tokenEscrowed: {
      type: Boolean,
      default: false,
    },
    tokenEscrowTxHash: {
      type: String,
    },
    tokenRefunded: {
      type: Boolean,
      default: false,
    },
    tokenRefundTxHash: {
      type: String,
    },
    // Token escrow tracking for cancel/reschedule of successful bookings
    cancelEscrowed: {
      type: Boolean,
      default: false,
    },
    cancelEscrowTxHash: {
      type: String,
    },
    rescheduleEscrowed: {
      type: Boolean,
      default: false,
    },
    rescheduleEscrowTxHash: {
      type: String,
    },
  },
  {
    timestamps: true,
  },
);

appointmentRequestSchema.index({ user: 1, status: 1 });
appointmentRequestSchema.index({ status: 1, scheduledFor: 1 });

const AppointmentRequest: IAppointmentRequestModel = mongoose.model<
  IAppointmentRequest,
  IAppointmentRequestModel
>("AppointmentRequest", appointmentRequestSchema);

export default AppointmentRequest;

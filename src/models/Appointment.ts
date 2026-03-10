import mongoose, { Document, Schema, Model, Types, CallbackError } from 'mongoose';

export interface IInvitee {
  email: string;
  name?: string;
  status: 'pending' | 'accepted' | 'declined';
  respondedAt?: Date;
}

export interface IReminder {
  minutesBefore: number;
  type: 'push' | 'email' | 'sms';
  sent: boolean;
  sentAt?: Date;
}

export interface IAttachment {
  name: string;
  url: string;
  type: string;
}

export interface IRecurrence {
  frequency?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly';
  interval: number;
  daysOfWeek?: number[];
  dayOfMonth?: number;
  endDate?: Date;
  count?: number;
}

export interface IAppointment extends Document {
  user: Types.ObjectId;
  title: string;
  description?: string;
  provider?: Types.ObjectId;
  providerName?: string;
  providerPhone?: string;
  providerAddress?: string;
  category?: Types.ObjectId;
  startTime: Date;
  endTime: Date;
  isAllDay: boolean;
  timezone: string;
  isRecurring: boolean;
  recurrence: IRecurrence;
  parentAppointment?: Types.ObjectId;
  status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no-show';
  bookingMethod: 'manual' | 'ai-call' | 'ai-sms';
  bookingRequest?: Types.ObjectId;
  invitees: IInvitee[];
  reminders: IReminder[];
  appleCalendarEventId?: string;
  notes?: string;
  attachments: IAttachment[];
  createdAt: Date;
  updatedAt: Date;
  durationMinutes: number;
}

interface IAppointmentModel extends Model<IAppointment> {}

const appointmentSchema = new Schema<IAppointment>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    title: {
      type: String,
      required: [true, 'Appointment title is required'],
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    provider: {
      type: Schema.Types.ObjectId,
      ref: 'Provider',
    },
    providerName: {
      type: String,
      trim: true,
    },
    providerPhone: {
      type: String,
      trim: true,
    },
    providerAddress: {
      type: String,
      trim: true,
    },
    category: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
    },
    startTime: {
      type: Date,
      required: [true, 'Start time is required'],
    },
    endTime: {
      type: Date,
      required: [true, 'End time is required'],
    },
    isAllDay: {
      type: Boolean,
      default: false,
    },
    timezone: {
      type: String,
      default: 'America/New_York',
    },
    isRecurring: {
      type: Boolean,
      default: false,
    },
    recurrence: {
      frequency: {
        type: String,
        enum: ['daily', 'weekly', 'biweekly', 'monthly', 'yearly'],
      },
      interval: {
        type: Number,
        default: 1,
      },
      daysOfWeek: [Number],
      dayOfMonth: Number,
      endDate: Date,
      count: Number,
    },
    parentAppointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
    },
    status: {
      type: String,
      enum: ['scheduled', 'confirmed', 'completed', 'cancelled', 'no-show'],
      default: 'scheduled',
    },
    bookingMethod: {
      type: String,
      enum: ['manual', 'ai-call', 'ai-sms'],
      default: 'manual',
    },
    bookingRequest: {
      type: Schema.Types.ObjectId,
      ref: 'AppointmentRequest',
    },
    invitees: [
      {
        email: String,
        name: String,
        status: {
          type: String,
          enum: ['pending', 'accepted', 'declined'],
          default: 'pending',
        },
        respondedAt: Date,
      },
    ],
    reminders: [
      {
        minutesBefore: Number,
        type: {
          type: String,
          enum: ['push', 'email', 'sms'],
          default: 'push',
        },
        sent: {
          type: Boolean,
          default: false,
        },
        sentAt: Date,
      },
    ],
    appleCalendarEventId: {
      type: String,
    },
    notes: {
      type: String,
      trim: true,
    },
    attachments: [
      {
        name: String,
        url: String,
        type: String,
      },
    ],
  },
  {
    timestamps: true,
  }
);

appointmentSchema.index({ user: 1, startTime: 1 });
appointmentSchema.index({ user: 1, status: 1 });
appointmentSchema.index({ user: 1, category: 1 });
appointmentSchema.index({ provider: 1 });
appointmentSchema.index({ parentAppointment: 1 });

appointmentSchema.virtual('durationMinutes').get(function () {
  return Math.round((this.endTime.getTime() - this.startTime.getTime()) / (1000 * 60));
});

appointmentSchema.pre('save', function (next) {
  if (this.endTime <= this.startTime) {
    const err = new Error('End time must be after start time') as CallbackError;
    return next(err);
  }
  next();
});

appointmentSchema.set('toJSON', { virtuals: true });
appointmentSchema.set('toObject', { virtuals: true });

const Appointment: IAppointmentModel = mongoose.model<IAppointment, IAppointmentModel>(
  'Appointment',
  appointmentSchema
);

export default Appointment;

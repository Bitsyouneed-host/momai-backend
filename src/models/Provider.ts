import mongoose, { Document, Schema, Model, Types } from 'mongoose';

export interface IAddress {
  street?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country: string;
}

export interface IOperatingHours {
  open?: string;
  close?: string;
  closed: boolean;
}

export interface IProvider extends Document {
  user: Types.ObjectId;
  name: string;
  businessType?: string;
  phone: string;
  email?: string;
  address: IAddress;
  website?: string;
  notes?: string;
  preferredContactMethod: 'call' | 'sms' | 'either';
  operatingHours: {
    monday: IOperatingHours;
    tuesday: IOperatingHours;
    wednesday: IOperatingHours;
    thursday: IOperatingHours;
    friday: IOperatingHours;
    saturday: IOperatingHours;
    sunday: IOperatingHours;
  };
  category?: Types.ObjectId;
  isFavorite: boolean;
  createdAt: Date;
  updatedAt: Date;
  fullAddress: string;
}

interface IProviderModel extends Model<IProvider> {}

const providerSchema = new Schema<IProvider>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    name: {
      type: String,
      required: [true, 'Provider name is required'],
      trim: true,
    },
    businessType: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
    },
    address: {
      street: String,
      city: String,
      state: String,
      zipCode: String,
      country: {
        type: String,
        default: 'USA',
      },
    },
    website: {
      type: String,
      trim: true,
    },
    notes: {
      type: String,
      trim: true,
    },
    preferredContactMethod: {
      type: String,
      enum: ['call', 'sms', 'either'],
      default: 'either',
    },
    operatingHours: {
      monday: { open: String, close: String, closed: { type: Boolean, default: false } },
      tuesday: { open: String, close: String, closed: { type: Boolean, default: false } },
      wednesday: { open: String, close: String, closed: { type: Boolean, default: false } },
      thursday: { open: String, close: String, closed: { type: Boolean, default: false } },
      friday: { open: String, close: String, closed: { type: Boolean, default: false } },
      saturday: { open: String, close: String, closed: { type: Boolean, default: false } },
      sunday: { open: String, close: String, closed: { type: Boolean, default: true } },
    },
    category: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
    },
    isFavorite: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

providerSchema.index({ user: 1 });
providerSchema.index({ user: 1, name: 'text', businessType: 'text' });

providerSchema.virtual('fullAddress').get(function () {
  const parts: string[] = [];
  if (this.address.street) parts.push(this.address.street);
  if (this.address.city) parts.push(this.address.city);
  if (this.address.state) parts.push(this.address.state);
  if (this.address.zipCode) parts.push(this.address.zipCode);
  return parts.join(', ');
});

providerSchema.set('toJSON', { virtuals: true });
providerSchema.set('toObject', { virtuals: true });

const Provider: IProviderModel = mongoose.model<IProvider, IProviderModel>(
  'Provider',
  providerSchema
);

export default Provider;

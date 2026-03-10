import mongoose, { Document, Schema, Model, Types } from 'mongoose';

export interface ICategory extends Document {
  user: Types.ObjectId;
  name: string;
  color: string;
  icon: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface ICategoryModel extends Model<ICategory> {}

const categorySchema = new Schema<ICategory>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    name: {
      type: String,
      required: [true, 'Category name is required'],
      trim: true,
    },
    color: {
      type: String,
      default: '#89CFF0', // Baby blue (app theme)
      match: [/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/, 'Please enter a valid hex color'],
    },
    icon: {
      type: String,
      default: 'calendar',
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

categorySchema.index({ user: 1, name: 1 }, { unique: true });

const Category: ICategoryModel = mongoose.model<ICategory, ICategoryModel>(
  'Category',
  categorySchema
);

export default Category;

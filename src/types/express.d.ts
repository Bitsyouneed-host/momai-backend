import { IUser } from '../models/User';
import { Types } from 'mongoose';

declare global {
  namespace Express {
    interface Request {
      user?: IUser;
      userId?: Types.ObjectId;
    }
  }
}

export {};

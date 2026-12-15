import type { Types } from "mongoose";

export {};

declare global {
  namespace Express {
    interface Request {
      authUser?: {
        id: string;
        name: string;
        email: string;
      };
      clientProfileId?: Types.ObjectId | null;
    }
  }
}

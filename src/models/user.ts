import { model, models, Schema, type Model } from "mongoose";

interface UserRecord {
  name: string;
  email: string;
  passwordHash: string;
}

const userSchema = new Schema<UserRecord>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
  },
  { timestamps: true },
);

export const User =
  (models.User as Model<UserRecord> | undefined) ??
  model<UserRecord>("User", userSchema);

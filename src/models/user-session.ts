import {
  model,
  models,
  Schema,
  type Model,
  type Types,
} from "mongoose";

interface UserSessionRecord {
  userId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
}

const userSessionSchema = new Schema<UserSessionRecord>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      expires: 0,
    },
  },
  { timestamps: true },
);

export const UserSession =
  (models.UserSession as Model<UserSessionRecord> | undefined) ??
  model<UserSessionRecord>("UserSession", userSessionSchema);

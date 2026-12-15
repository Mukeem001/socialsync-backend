import { model, models, Schema, type Model, type Types } from "mongoose";

interface ClientProfileRecord {
  userId: Types.ObjectId;
  name: string;
  contactEmail: string;
  createdAt: Date;
  updatedAt: Date;
}

const clientProfileSchema = new Schema<ClientProfileRecord>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    contactEmail: {
      type: String,
      required: true,
      trim: true,
      maxlength: 254,
    },
  },
  { timestamps: true },
);

clientProfileSchema.index({ userId: 1, createdAt: 1 });

export const ClientProfile =
  (models.ClientProfile as Model<ClientProfileRecord> | undefined) ??
  model<ClientProfileRecord>("ClientProfile", clientProfileSchema);

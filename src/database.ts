import mongoose from "mongoose";

export async function connectDatabase() {
  const uri = process.env.MONGODB_URI?.trim();

  if (!uri) {
    throw new Error(
      "MONGODB_URI is required. Add your MongoDB connection string to backend/.env.",
    );
  }

  if (uri.includes("<") || uri.includes(">")) {
    throw new Error(
      "MONGODB_URI still contains placeholders. Replace them with your Atlas values in backend/.env.",
    );
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  console.log("Connected to MongoDB.");
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}

import mongoose from "mongoose";
import config from "./env";

// Fix indexes to support wallet-based auth (email can be null)
const fixUserIndexes = async (): Promise<void> => {
  try {
    const db = mongoose.connection.db;
    if (!db) return;

    const collection = db.collection("users");
    const indexes = await collection.indexes();

    // Check if email index exists and is not sparse
    const emailIndex = indexes.find(
      (idx: { key?: { email?: number } }) => idx.key?.email === 1,
    );
    if (emailIndex && !emailIndex.sparse) {
      console.log("Fixing email index to be sparse...");
      try {
        await collection.dropIndex("email_1");
        console.log("Dropped old email index");
      } catch (e) {
        // Index might not exist
      }
      await collection.createIndex(
        { email: 1 },
        { unique: true, sparse: true },
      );
      console.log("Created new sparse email index");
    }

    // Check walletAddress index
    const walletIndex = indexes.find(
      (idx: { key?: { walletAddress?: number } }) =>
        idx.key?.walletAddress === 1,
    );
    if (!walletIndex) {
      console.log("Creating walletAddress index...");
      await collection.createIndex(
        { walletAddress: 1 },
        { unique: true, sparse: true },
      );
      console.log("Created walletAddress index");
    }
  } catch (error) {
    console.error("Error fixing indexes:", error);
    // Don't crash - just log the error
  }
};

const connectDB = async (): Promise<void> => {
  try {
    const conn = await mongoose.connect(config.mongoUri);
    console.log(`MongoDB Connected: ${conn.connection.host}`);

    // Fix indexes after connection
    await fixUserIndexes();
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";
    console.error(`Error connecting to MongoDB: ${errorMessage}`);
    process.exit(1);
  }
};

export default connectDB;

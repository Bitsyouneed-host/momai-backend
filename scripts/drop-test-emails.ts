import mongoose from "mongoose";

const MONGODB_URI =
  process.env.MONGODB_URI || "mongodb://localhost:27017/mom_ai";

const EMAILS_TO_DROP = [
  "github@bitsyouneed.com",
  "subscriptions@bitsyouneed.com",
];

async function main() {
  console.log("Connecting to MongoDB...");
  await mongoose.connect(MONGODB_URI);
  console.log("Connected.");

  const db = mongoose.connection.db!;
  const users = db.collection("users");

  for (const email of EMAILS_TO_DROP) {
    const result = await users.deleteMany({ email });
    console.log(`Deleted ${result.deletedCount} user(s) with email: ${email}`);
  }

  await mongoose.disconnect();
  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

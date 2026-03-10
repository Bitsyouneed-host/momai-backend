/**
 * Script to regenerate wallets for existing email users
 * This adds mnemonic phrases to wallets that were created before the update
 *
 * Run with: npx ts-node scripts/regenerate-wallets.ts
 */

import mongoose from "mongoose";
import dotenv from "dotenv";
import User from "../src/models/User";
import { generateLocalWallet } from "../src/utils/wallet";

dotenv.config();

async function regenerateWallets() {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    console.error("MONGODB_URI not set");
    process.exit(1);
  }

  console.log("Connecting to MongoDB...");
  await mongoose.connect(mongoUri);
  console.log("Connected!\n");

  // Find all email users with local wallets that don't have a mnemonic
  const users = await User.find({
    authMethod: "email",
    "generatedWallet.provider": "local",
    "generatedWallet.address": { $exists: true },
  }).select("+generatedWallet.encryptedPrivateKey +generatedWallet.encryptedMnemonic");

  console.log(`Found ${users.length} email users with local wallets\n`);

  let regeneratedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;

  for (const user of users) {
    try {
      // Check if user already has a mnemonic
      if (user.generatedWallet?.encryptedMnemonic) {
        console.log(`[SKIP] ${user.email} - already has mnemonic`);
        skippedCount++;
        continue;
      }

      const oldAddress = user.generatedWallet?.address;

      // Generate new wallet with mnemonic
      const newWallet = generateLocalWallet();

      // Update user's wallet
      user.generatedWallet = newWallet;
      await user.save();

      console.log(`[REGENERATED] ${user.email}`);
      console.log(`  Old address: ${oldAddress}`);
      console.log(`  New address: ${newWallet.address}`);
      console.log("");

      regeneratedCount++;
    } catch (error) {
      console.error(`[ERROR] ${user.email}: ${error}`);
      errorCount++;
    }
  }

  console.log("\n========== Summary ==========");
  console.log(`Total users processed: ${users.length}`);
  console.log(`Wallets regenerated: ${regeneratedCount}`);
  console.log(`Skipped (already had mnemonic): ${skippedCount}`);
  console.log(`Errors: ${errorCount}`);

  await mongoose.disconnect();
  console.log("\nDone!");
}

regenerateWallets().catch(console.error);

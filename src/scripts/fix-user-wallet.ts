// Run with: npx ts-node src/scripts/fix-user-wallet.ts <email>
import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();

const email = process.argv[2];
if (!email) {
  console.log('Usage: npx ts-node src/scripts/fix-user-wallet.ts <email>');
  process.exit(1);
}

async function fixUserWallet() {
  await mongoose.connect(process.env.MONGODB_URI!);
  console.log('Connected to MongoDB');
  
  const db = mongoose.connection.db!;
  const user = await db.collection('users').findOne({ email: email.toLowerCase() });
  
  if (!user) {
    console.log('User not found:', email);
    process.exit(1);
  }
  
  console.log('Found user:', user.email);
  console.log('Current wallet:', JSON.stringify(user.generatedWallet, null, 2));
  
  // Delete the user so they can re-register fresh
  await db.collection('users').deleteOne({ email: email.toLowerCase() });
  console.log('User deleted. They can now register again.');
  
  await mongoose.disconnect();
}

fixUserWallet().catch(console.error);

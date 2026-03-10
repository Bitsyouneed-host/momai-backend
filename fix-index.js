const mongoose = require('mongoose');

async function fixIndex() {
  const uri = process.env.MONGODB_URI;
  console.log('Connecting to MongoDB...');
  await mongoose.connect(uri);
  console.log('Connected!');
  
  const db = mongoose.connection.db;
  const collection = db.collection('users');
  
  // List current indexes
  console.log('Current indexes:');
  const indexes = await collection.indexes();
  console.log(JSON.stringify(indexes, null, 2));
  
  // Drop the email index if it exists
  try {
    await collection.dropIndex('email_1');
    console.log('Dropped email_1 index');
  } catch (e) {
    console.log('email_1 index not found or already dropped:', e.message);
  }
  
  // Create sparse index
  await collection.createIndex({ email: 1 }, { unique: true, sparse: true });
  console.log('Created new sparse email index');
  
  // Verify
  console.log('New indexes:');
  const newIndexes = await collection.indexes();
  console.log(JSON.stringify(newIndexes, null, 2));
  
  await mongoose.disconnect();
  console.log('Done!');
}

fixIndex().catch(console.error);

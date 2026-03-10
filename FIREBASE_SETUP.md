# Firebase Setup for MOM AI Backend (Android Push Notifications)

This guide explains how to set up Firebase Cloud Messaging (FCM) for Android push notifications in production.

## 📋 Overview

The MOM AI backend now supports both:
- **APNs** (Apple Push Notification service) for iOS
- **FCM** (Firebase Cloud Messaging) for Android

## 🚀 Quick Setup

### 1. Create Firebase Project

1. Go to [Firebase Console](https://console.firebase.google.com/)
2. Click **Add Project** (or use existing)
3. Enter project name: **MOM AI**
4. Accept terms and click **Continue**
5. Disable Google Analytics (optional)
6. Click **Create Project**

### 2. Add Android App to Firebase

1. In Firebase Console, click the **Android icon** to add an Android app
2. **Package name:** `com.momai`
3. **App nickname:** MOM AI Android
4. **SHA-1**: Leave blank for now (add later for production)
5. Click **Register App**
6. Download `google-services.json`
7. Save this file - you'll need it for the Android app

### 3. Generate Service Account Key

1. In Firebase Console, go to **Project Settings** (gear icon)
2. Click **Service Accounts** tab
3. Click **Generate New Private Key**
4. Click **Generate Key** to download JSON file
5. Save the file as `firebase-service-account.json`

⚠️ **IMPORTANT**: Keep this file secure! Never commit it to git!

## 🔧 Backend Configuration

### Option 1: Using Service Account JSON (Recommended for Railway/Production)

1. Copy the entire contents of `firebase-service-account.json`
2. Minify it to a single line (remove all line breaks)
3. Add to your environment variables:

```bash
FIREBASE_SERVICE_ACCOUNT='{"type":"service_account","project_id":"your-project",...}'
```

**For Railway:**
1. Go to your Railway project
2. Click **Variables** tab
3. Add new variable:
   - **Name:** `FIREBASE_SERVICE_ACCOUNT`
   - **Value:** (paste the entire minified JSON)

### Option 2: Using Service Account File (Local Development)

1. Place `firebase-service-account.json` in your backend root directory
2. Add to your `.env` file:

```bash
GOOGLE_APPLICATION_CREDENTIALS=./firebase-service-account.json
```

3. Make sure to add this to `.gitignore`:

```
# Firebase
firebase-service-account.json
```

## 📝 Environment Variables

Add these to your `.env` (local) or Railway Variables (production):

```bash
# Firebase Cloud Messaging (Android)
FIREBASE_SERVICE_ACCOUNT='{"type":"service_account",...}'  # Entire JSON as single line
# OR
GOOGLE_APPLICATION_CREDENTIALS=./firebase-service-account.json  # Path to file
```

## 🧪 Testing FCM Integration

### 1. Backend Initialization

When your backend starts, you should see:

```
✅ APNs provider initialized
✅ Firebase Admin (FCM) initialized from service account
```

If you see:
```
⚠️  Firebase credentials not configured - Android push notifications disabled
```

Then FCM is not properly configured.

### 2. Test Sending Notification

You can test FCM with this curl command:

```bash
curl -X POST https://your-backend.railway.app/api/users/me/device-token \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "token": "ANDROID_FCM_TOKEN",
    "platform": "android"
  }'
```

Then trigger a test notification from the backend.

## 🔒 Security Best Practices

### 1. Never Commit Service Account Keys

Add to `.gitignore`:
```
firebase-service-account.json
.env
```

### 2. Use Environment Variables in Production

✅ **Good:**
```bash
FIREBASE_SERVICE_ACCOUNT='{"type":"service_account",...}'
```

❌ **Bad:**
```javascript
// Don't hardcode in code!
const serviceAccount = require('./firebase-service-account.json');
```

### 3. Rotate Keys Periodically

1. Generate new service account key
2. Update environment variable
3. Delete old key from Firebase Console
4. Redeploy backend

## 📱 Android App Configuration

The Android app also needs `google-services.json`:

1. Download from Firebase Console (Android app section)
2. Place in `android/app/google-services.json`
3. This file is for the app, not the backend
4. Add to `.gitignore` in Android project

## 🔄 Notification Flow

1. **Android App Starts**
   - FCM generates device token
   - App sends token to backend: `POST /api/users/me/device-token`
   - Backend stores token with `platform: "android"`

2. **Backend Sends Notification**
   - Backend retrieves user's device tokens
   - Separates iOS and Android tokens
   - Sends to APNs for iOS tokens
   - Sends to FCM for Android tokens

3. **Android Receives Notification**
   - FCM delivers notification
   - `MomAIFirebaseMessagingService` handles it
   - Shows notification to user

## 🧩 Backend Code Structure

The notification service automatically handles both platforms:

```typescript
// Backend sends to all user devices (iOS + Android)
await sendMulticastNotification(
  user.deviceTokens,  // Contains both iOS and Android tokens
  "Title",
  "Message body",
  { type: "appointment_reminder" }
);
```

Internally, it:
1. Separates iOS and Android tokens
2. Sends to APNs for iOS
3. Sends to FCM for Android
4. Returns combined results

## 🐛 Troubleshooting

### Backend doesn't initialize FCM

**Symptoms:**
```
⚠️  Firebase credentials not configured
```

**Solutions:**
1. Check `FIREBASE_SERVICE_ACCOUNT` environment variable is set
2. Verify JSON is properly formatted (no line breaks in Railway)
3. Check JSON is valid with `JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)`

### "Invalid service account" error

**Cause:** JSON is malformed or incorrectly copied

**Solution:**
1. Re-download from Firebase Console
2. Use a JSON minifier to create single line
3. Escape any special characters if needed

### Android app not receiving notifications

**Checklist:**
- [ ] `google-services.json` exists in `android/app/`
- [ ] App has notification permission (Android 13+)
- [ ] Device token registered with backend
- [ ] Backend FCM is initialized
- [ ] Check Logcat for FCM errors

## 📊 Monitoring

### Firebase Console

View notification delivery stats:
1. Firebase Console → **Cloud Messaging**
2. See delivery success/failure rates

### Backend Logs

Look for:
```
✅ FCM notification sent: msg_abc123
❌ FCM error: messaging/invalid-registration-token
```

### Remove Invalid Tokens

Backend automatically removes invalid tokens:
- `messaging/invalid-registration-token`
- `messaging/registration-token-not-registered`

## 🔄 Updating Backend

When deploying backend updates:

1. **Railway Automatic Deploy:**
   - Push to GitHub
   - Railway auto-deploys
   - Environment variables persist

2. **Manual Deploy:**
   ```bash
   railway up
   ```

3. **Verify After Deploy:**
   - Check logs for "✅ Firebase Admin (FCM) initialized"
   - Test sending notification
   - Monitor error rates

## 📚 Resources

- [Firebase Admin SDK](https://firebase.google.com/docs/admin/setup)
- [FCM Server Documentation](https://firebase.google.com/docs/cloud-messaging/server)
- [Service Account Keys](https://cloud.google.com/iam/docs/service-accounts)

## ✅ Deployment Checklist

Before deploying to production:

- [ ] Firebase project created
- [ ] Android app added to Firebase
- [ ] Service account key generated
- [ ] `FIREBASE_SERVICE_ACCOUNT` added to Railway
- [ ] Backend deployed and FCM initialized
- [ ] Android app has `google-services.json`
- [ ] Test notification sent successfully
- [ ] Invalid token removal working
- [ ] Monitoring in place

## 🎯 Next Steps

1. **Set up Firebase** following this guide
2. **Update backend** with service account credentials
3. **Deploy backend** to Railway
4. **Build Android app** with `google-services.json`
5. **Test notifications** end-to-end

---

**Need Help?**
- Check backend logs for initialization errors
- Verify JSON formatting in environment variables
- Test with Firebase Console test messages
- Contact: support@momai.app

**Last Updated:** 2026-01-26
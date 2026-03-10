# MOM AI - Backend API

The backend API for **MOM AI** — an AI-powered appointment booking platform with Web3 integration. Handles authentication, AI booking orchestration, wallet management, token escrow, push notifications, and smart contract interactions. Built with Node.js, Express, TypeScript, and MongoDB.

## Tech Stack

| Technology | Purpose |
|-----------|---------|
| **Node.js** + **Express** | REST API framework |
| **TypeScript** | Type safety |
| **MongoDB** + **Mongoose** | Database + ODM |
| **ethers.js 6** | On-chain interactions (escrow, minting, token transfers) |
| **Twilio** | SMS-based AI booking |
| **Retell.ai** | AI voice agent for phone call bookings |
| **Firebase Admin** | Push notifications (FCM) for iOS + Android |
| **Nodemailer** | Email (OTP codes, transfer verification, notifications) |
| **jsonwebtoken** | JWT authentication with refresh tokens |
| **OpenAI / Anthropic** | AI conversation processing |

## Getting Started

```bash
git clone https://github.com/Bitsyouneed-host/momai-backend.git
cd momai-backend
npm install
cp .env.example .env    # Fill in your keys
npm run dev             # http://localhost:3000
```

### Prerequisites

- Node.js 18+
- MongoDB (local or Atlas)
- Twilio account (for SMS booking)
- Retell.ai API key (for voice booking)
- Firebase project (for push notifications)
- Avalanche wallet with testnet AVAX (for on-chain operations)

## Environment Variables

See `.env.example` for all required variables. Key categories:

| Category | Variables | Purpose |
|----------|-----------|---------|
| **Server** | `PORT`, `NODE_ENV` | Server configuration |
| **Database** | `MONGODB_URI` | MongoDB connection string |
| **Auth** | `JWT_SECRET`, `JWT_EXPIRES_IN` | JWT token signing |
| **Email** | `GMAIL_USER`, `GMAIL_APP_PASSWORD` | OTP codes, notifications |
| **AI Voice** | `RETELL_API_KEY` | Retell.ai voice agents |
| **SMS** | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | Twilio SMS booking |
| **Push** | `FIREBASE_SERVICE_ACCOUNT` | Firebase Cloud Messaging |
| **Blockchain** | `MOMAI_TOKEN_ADDRESS_*`, `MOMAI_ESCROW_CONTRACT_ADDRESS` | Smart contract addresses |
| **Wallets** | `NFT_MINTING_PRIVATE_KEY`, `ESCROW_BACKEND_PRIVATE_KEY` | On-chain signing |
| **Payments** | `PAYMENT_WALLET_ADDRESS`, `ESCROW_TREASURY_WALLET` | Revenue wallets |

## API Routes

### Authentication (`/api/auth`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/send-code` | Send 6-digit OTP code to email |
| POST | `/verify-code` | Verify OTP and login/register |
| POST | `/wallet-login` | Authenticate via wallet signature |
| POST | `/refresh-token` | Refresh JWT access token |
| POST | `/complete-profile` | Complete profile after first login |

### Users (`/api/users`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/me` | Get current user profile |
| PATCH | `/me` | Update profile |
| GET | `/me/wallet` | Get wallet info + balances |
| POST | `/me/wallet/send/send-code` | Send OTP for fund transfer |
| POST | `/me/wallet/send/confirm` | Verify OTP + execute transfer |
| POST | `/me/wallet/export/send-code` | Send OTP for key export |
| POST | `/me/wallet/export/verify-code` | Verify OTP + return private key |
| POST | `/me/connect-email` | Link email to wallet account |
| POST | `/me/connect-email/verify` | Verify email linking code |

### AI Booking (`/api/booking`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/pre-check` | Check if user can book (tokens, escrow approval) |
| POST | `/request` | Create AI booking request (escrows 1 MOMAI token) |
| GET | `/requests` | List user's booking requests |
| GET | `/request/:id` | Get booking details + transcript |
| POST | `/request/:id/cancel` | Cancel a booking |
| POST | `/request/:id/reschedule` | Reschedule a booking |
| POST | `/request/:id/try-new-provider` | Retry with different provider |
| POST | `/approve-escrow` | Approve escrow contract (email users) |

### Appointments (`/api/appointments`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | List appointments (with filters) |
| POST | `/` | Create manual appointment |
| GET | `/:id` | Get appointment details |
| PATCH | `/:id` | Update appointment |
| DELETE | `/:id` | Delete appointment |

### Subscription (`/api/subscription`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/status` | Get subscription status + NFT pass info |
| POST | `/verify-mint` | Verify NFT mint transaction + mint MOMAI tokens |
| POST | `/verify-apple` | Verify Apple IAP receipt |

### Providers (`/api/providers`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | List user's providers |
| POST | `/` | Add a provider |
| PATCH | `/:id` | Update provider |
| DELETE | `/:id` | Delete provider |
| PATCH | `/:id/favorite` | Toggle favorite |

### Search (`/api/search`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/places` | Search Google Places by query + location |
| GET | `/places/:placeId` | Get place details |

### Webhooks (`/api/webhooks`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/twilio/sms` | Twilio SMS status callback |
| POST | `/retell` | Retell.ai call event webhook |
| POST | `/retell/transcript` | Retell.ai transcript webhook |

### Admin (`/api/admin`)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/stats` | Dashboard stats |
| GET | `/analytics` | Time-series analytics |
| GET | `/users` | Paginated user list |
| GET | `/users/:id` | User details + history |
| POST | `/users/:id/grant-tokens` | Mint tokens to user |
| GET | `/bookings` | Paginated booking list |
| GET | `/bookings/:id` | Booking details |
| GET | `/transactions` | Transaction history |
| POST | `/notifications/send` | Send push notification |
| POST | `/notifications/broadcast` | Broadcast notification |

## Database Models

| Model | File | Description |
|-------|------|-------------|
| **User** | `models/User.ts` | User profile, auth, wallet (encrypted), device tokens, subscription |
| **AppointmentRequest** | `models/AppointmentRequest.ts` | AI booking requests with status, transcript, escrow tracking |
| **Appointment** | `models/Appointment.ts` | Confirmed appointments with recurrence, reminders, invitees |
| **Provider** | `models/Provider.ts` | Saved providers with contact info, business hours, favorites |
| **Category** | `models/Category.ts` | Service categories (dental, medical, salon, etc.) |
| **TokenSpend** | `models/TokenSpend.ts` | MOMAI token spend/refund audit log |
| **Transaction** | `models/Transaction.ts` | Blockchain transaction records |

## Services

| Service | File | Purpose |
|---------|------|---------|
| **Retell.ai** | `services/retell.ts` | AI voice agents — calls providers, books appointments |
| **Twilio** | `services/twilio.ts` | SMS-based booking fallback |
| **Email** | `services/email.ts` | OTP codes, transfer verification, booking notifications |
| **Notification** | `services/notification.ts` | Firebase FCM push notifications (iOS + Android) |
| **MomAI Token** | `services/momaiToken.ts` | ERC-20 token operations: balance, deduct, escrow, refund |
| **NFT Minting** | `services/nftMinting.ts` | ERC-721 season pass minting + metadata |
| **Blockchain** | `services/blockchain.ts` | Chain config, provider setup, USDT operations |
| **Chainlink Oracle** | `services/chainlinkOracle.ts` | AVAX/USD price feed for NFT pricing |
| **Places** | `services/places.ts` | Google Places API for provider search |
| **Scheduler** | `services/scheduler.ts` | Cron jobs for appointment reminders + scheduled bookings |
| **Coinbase CDP** | `services/coinbaseCDP.ts` | Coinbase wallet integration |

## Wallet System

The backend generates and manages wallets for email-authenticated users.

### How It Works

1. User registers with email → `ethers.Wallet.createRandom()` generates a new Avalanche wallet
2. Private key and mnemonic are encrypted with **AES-256-CBC** (key derived from env var)
3. Encrypted data stored in MongoDB with `select: false` — never returned in API responses
4. Public address is used for all on-chain interactions

### When Private Keys Are Decrypted

Private keys are **only** decrypted in-memory for these operations:

| Operation | Trigger | OTP Required |
|-----------|---------|-------------|
| Escrow approval | Auto-approve during booking | No (automatic) |
| Send funds | User sends AVAX/USDT/MOMAI/NFT | Yes |
| Export wallet | User exports private key | Yes |

### Wallet Roles

| Wallet | Purpose | Env Var |
|--------|---------|---------|
| **Backend Wallet** | Calls escrow/refund/release on smart contracts | `ESCROW_BACKEND_PRIVATE_KEY` |
| **Treasury Wallet** | Receives tokens from successful bookings | `ESCROW_TREASURY_WALLET` |
| **Payment Wallet** | Receives AVAX/USDT from NFT purchases | `PAYMENT_WALLET_ADDRESS` |
| **Minting Wallet** | Deploys contracts, mints tokens + NFTs | `NFT_MINTING_PRIVATE_KEY` |

## Token Escrow Flow

```
User creates booking
        │
        ▼
Backend calls escrowToken() — 1 MOMAI locked in escrow contract
        │
   ┌────┴────┐
   ▼         ▼
Success    Failure/Cancel
   │         │
   ▼         ▼
releaseToTreasury()    refundToUser()
Token → treasury       Token → user wallet
```

### Launch Promo (First 100 Users)

New email-verified users receive:
- 10 MOMAI tokens (minted on-chain)
- 0.05 AVAX (gas for transactions)
- 29 USDT.BMW (testnet stablecoin)

## Blockchain Config

| Config | Value |
|--------|-------|
| **Network** | Avalanche Fuji Testnet (Chain ID: 43113) |
| **RPC** | `https://api.avax-test.network/ext/bc/C/rpc` |
| **Explorer** | [testnet.snowtrace.io](https://testnet.snowtrace.io) |

### Deployed Contracts (Testnet)

| Contract | Address | Purpose |
|----------|---------|---------|
| MomAISeasonPass (ERC-721) | `0x88a5036f9DCd85bcAC8564CB2Ef4781F8Bb14595` | NFT subscription passes |
| MomAIToken (ERC-20) | `0x9b1341ce9a841318C9e111aFB73F94ef62Efd783` | MOMAI utility token |
| MomAIEscrow | `0x0ff2E031c64731eb94828CFf6F9ecB6d8E901187` | Token escrow for bookings |
| MockUSDT (ERC-20) | `0xb64808c1Aaf5374794aE91C7C6331f48367fec32` | Test stablecoin (USDT.BMW) |

## Project Structure

```
src/
├── config/
│   └── env.ts                  # Environment variable loader
├── middleware/
│   ├── auth.ts                 # JWT authentication middleware
│   └── validate.ts             # Express-validator middleware
├── models/                     # Mongoose schemas
│   ├── User.ts                 # User + encrypted wallet
│   ├── AppointmentRequest.ts   # AI booking requests
│   ├── Appointment.ts          # Confirmed appointments
│   ├── Provider.ts             # Saved providers
│   ├── Category.ts             # Service categories
│   ├── TokenSpend.ts           # Token audit log
│   └── Transaction.ts          # Blockchain transactions
├── routes/                     # Express route handlers
│   ├── auth.ts                 # Authentication endpoints
│   ├── users.ts                # User profile + wallet endpoints
│   ├── booking.ts              # AI booking + escrow
│   ├── appointments.ts         # Appointment CRUD
│   ├── subscription.ts         # Subscription + NFT verification
│   ├── providers.ts            # Provider management
│   ├── search.ts               # Google Places search
│   ├── webhooks.ts             # Twilio + Retell webhooks
│   ├── voice.ts                # Voice call endpoints
│   ├── admin.ts                # Admin panel API
│   ├── tokenSpend.ts           # Token history
│   └── integrations.ts         # Third-party integrations
├── services/                   # Business logic
│   ├── retell.ts               # AI voice agents
│   ├── twilio.ts               # SMS booking
│   ├── email.ts                # Email notifications
│   ├── notification.ts         # Push notifications (FCM)
│   ├── momaiToken.ts           # Token + escrow operations
│   ├── nftMinting.ts           # NFT minting
│   ├── blockchain.ts           # Chain config + USDT
│   ├── chainlinkOracle.ts      # AVAX/USD price feed
│   ├── places.ts               # Google Places API
│   ├── scheduler.ts            # Cron jobs
│   └── coinbaseCDP.ts          # Coinbase wallet
├── utils/
│   └── wallet.ts               # Wallet encryption/decryption
└── index.ts                    # Entry point
```

## Build & Deploy

```bash
npm run build     # TypeScript compile → dist/
npm start         # Run production build
npm run dev       # Development with hot reload
```

Deployed to **Railway** with environment variables managed via `railway variables`.

```bash
cd backend
railway up        # Deploy to Railway
```

## Security

- All secrets loaded from environment variables — never hardcoded
- Wallet private keys encrypted with AES-256-CBC at rest in MongoDB
- Private keys only decrypted in-memory for the duration of a transaction
- JWT authentication with refresh token rotation
- OTP email verification required for fund transfers and key export
- Express-validator on all route inputs
- `select: false` on all sensitive database fields
- `.env` is gitignored — use `.env.example` as a template

## Related Repositories

- [momai-web](https://github.com/Bitsyouneed-host/momai-web) — React web app
- [momai-android](https://github.com/Bitsyouneed-host/momai-android) — Android app (Kotlin/Jetpack Compose) *(coming soon)*
- [momai-ios](https://github.com/Bitsyouneed-host/momai-ios) — iOS app (Swift/SwiftUI) *(coming soon)*
- [momai-contracts](https://github.com/Bitsyouneed-host/momai-contracts) — Solidity smart contracts *(coming soon)*

## License

Proprietary. All rights reserved.

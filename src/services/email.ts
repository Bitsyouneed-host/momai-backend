import nodemailer from "nodemailer";

// Gmail SMTP configuration
const GMAIL_USER = process.env.GMAIL_USER || "";
const GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD || "";
const FROM_NAME = process.env.FROM_NAME || "MOM AI";

// Create reusable transporter using Gmail SMTP
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: GMAIL_USER,
    pass: GMAIL_APP_PASSWORD,
  },
});

interface EmailOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

/**
 * Send an email using Gmail SMTP
 */
export async function sendEmail(options: EmailOptions): Promise<void> {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) {
    console.warn("[Email] Gmail not configured, skipping email send");
    console.log(`[Email] Would have sent to ${options.to}: ${options.subject}`);
    return;
  }

  try {
    await transporter.sendMail({
      from: `"${FROM_NAME}" <${GMAIL_USER}>`,
      to: options.to,
      subject: options.subject,
      text: options.text || "",
      html: options.html || options.text || "",
    });

    console.log(`[Email] Sent email to ${options.to}: ${options.subject}`);
  } catch (error) {
    console.error("[Email] Failed to send email:", error);
    throw error;
  }
}

/**
 * Send verification code email for trial activation
 */
export async function sendTrialVerificationEmail(
  to: string,
  code: string,
): Promise<void> {
  await sendEmail({
    to,
    subject: "MOM AI - Verify your email for free trial",
    html: `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
            .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
            .logo { text-align: center; margin-bottom: 30px; }
            .code {
              font-size: 36px;
              font-weight: bold;
              letter-spacing: 8px;
              color: #89CFF0;
              text-align: center;
              padding: 20px;
              background: #f5f5f5;
              border-radius: 10px;
              margin: 30px 0;
            }
            .footer { text-align: center; color: #666; font-size: 14px; margin-top: 40px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="logo">
              <h1 style="color: #89CFF0;">MOM AI</h1>
            </div>
            <h2>Welcome to MOM AI!</h2>
            <p>Verify your email to start your free trial and let our AI book appointments for you.</p>
            <p>Your verification code is:</p>
            <div class="code">${code}</div>
            <p>This code expires in 10 minutes.</p>
            <p>If you didn't request this, you can safely ignore this email.</p>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} MOM AI. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `,
    text: `Your MOM AI verification code is: ${code}\n\nThis code expires in 10 minutes.\n\nIf you didn't request this, you can safely ignore this email.`,
  });
}

/**
 * Send password reset code email
 */
export async function sendPasswordResetEmail(
  to: string,
  code: string,
): Promise<void> {
  await sendEmail({
    to,
    subject: "MOM AI - Password Reset Code",
    html: `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
            .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
            .logo { text-align: center; margin-bottom: 30px; }
            .code {
              font-size: 36px;
              font-weight: bold;
              letter-spacing: 8px;
              color: #89CFF0;
              text-align: center;
              padding: 20px;
              background: #f5f5f5;
              border-radius: 10px;
              margin: 30px 0;
            }
            .footer { text-align: center; color: #666; font-size: 14px; margin-top: 40px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="logo">
              <h1 style="color: #89CFF0;">MOM AI</h1>
            </div>
            <h2>Password Reset Request</h2>
            <p>We received a request to reset your password. Use the code below to continue:</p>
            <div class="code">${code}</div>
            <p>This code expires in 10 minutes.</p>
            <p>If you didn't request a password reset, you can safely ignore this email.</p>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} MOM AI. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `,
    text: `Your MOM AI password reset code is: ${code}\n\nThis code expires in 10 minutes.\n\nIf you didn't request this, you can safely ignore this email.`,
  });
}

/**
 * Send passwordless sign-in code email
 */
export async function sendSignInCodeEmail(
  to: string,
  code: string,
): Promise<void> {
  await sendEmail({
    to,
    subject: "MOM AI - Your Sign In Code",
    html: `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
            .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
            .logo { text-align: center; margin-bottom: 30px; }
            .code {
              font-size: 36px;
              font-weight: bold;
              letter-spacing: 8px;
              color: #89CFF0;
              text-align: center;
              padding: 20px;
              background: #f5f5f5;
              border-radius: 10px;
              margin: 30px 0;
            }
            .footer { text-align: center; color: #666; font-size: 14px; margin-top: 40px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="logo">
              <h1 style="color: #89CFF0;">MOM AI</h1>
            </div>
            <h2>Your Sign In Code</h2>
            <p>Enter this code in the app to sign in:</p>
            <div class="code">${code}</div>
            <p>This code expires in 10 minutes.</p>
            <p>If you didn't request this code, you can safely ignore this email.</p>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} MOM AI. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `,
    text: `Your MOM AI sign in code is: ${code}\n\nThis code expires in 10 minutes.\n\nIf you didn't request this, you can safely ignore this email.`,
  });
}

export async function sendWalletExportCodeEmail(
  to: string,
  code: string,
): Promise<void> {
  await sendEmail({
    to,
    subject: "MOM AI - Wallet Export Verification",
    html: `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
            .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
            .logo { text-align: center; margin-bottom: 30px; }
            .code {
              font-size: 36px;
              font-weight: bold;
              letter-spacing: 8px;
              color: #F97316;
              text-align: center;
              padding: 20px;
              background: #FEF2F2;
              border-radius: 10px;
              margin: 30px 0;
            }
            .warning { background: #FEF2F2; padding: 15px; border-radius: 10px; color: #DC2626; font-size: 14px; margin: 20px 0; }
            .footer { text-align: center; color: #666; font-size: 14px; margin-top: 40px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="logo">
              <h1 style="color: #89CFF0;">MOM AI</h1>
            </div>
            <h2>Wallet Export Verification</h2>
            <p>Enter this code to export your wallet private key:</p>
            <div class="code">${code}</div>
            <div class="warning">
              <strong>Security Warning:</strong> Your private key gives full access to your wallet and funds. Never share it with anyone.
            </div>
            <p>This code expires in 10 minutes.</p>
            <p>If you didn't request this, someone may be trying to access your wallet. Please secure your account immediately.</p>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} MOM AI. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `,
    text: `Your MOM AI wallet export verification code is: ${code}\n\nThis code expires in 10 minutes.\n\nWARNING: Your private key gives full access to your wallet and funds. Never share it with anyone.\n\nIf you didn't request this, someone may be trying to access your wallet.`,
  });
}

export async function sendWalletTransferCodeEmail(
  to: string,
  code: string,
  tokenType: string,
  amount: string,
  recipient: string,
): Promise<void> {
  const tokenLabel = tokenType === "avax" ? "AVAX" : tokenType === "usdt" ? "USDT" : tokenType === "momai" ? "MOMAI" : "NFT Season Pass";
  const amountLabel = tokenType === "nft" ? `Token #${amount}` : `${amount} ${tokenLabel}`;
  await sendEmail({
    to,
    subject: "MOM AI - Confirm Your Transfer",
    html: `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
            .container { max-width: 600px; margin: 0 auto; padding: 40px 20px; }
            .logo { text-align: center; margin-bottom: 30px; }
            .code {
              font-size: 36px;
              font-weight: bold;
              letter-spacing: 8px;
              color: #F97316;
              text-align: center;
              padding: 20px;
              background: #FFF7ED;
              border-radius: 10px;
              margin: 30px 0;
            }
            .details { background: #F5F5F5; padding: 15px; border-radius: 10px; margin: 20px 0; font-size: 14px; }
            .details dt { color: #666; font-size: 12px; margin-top: 8px; }
            .details dd { margin: 2px 0 0 0; font-weight: bold; word-break: break-all; }
            .warning { background: #FEF2F2; padding: 15px; border-radius: 10px; color: #DC2626; font-size: 14px; margin: 20px 0; }
            .footer { text-align: center; color: #666; font-size: 14px; margin-top: 40px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="logo">
              <h1 style="color: #89CFF0;">MOM AI</h1>
            </div>
            <h2>Confirm Your Transfer</h2>
            <p>Enter this code to confirm your transfer:</p>
            <div class="code">${code}</div>
            <dl class="details">
              <dt>Sending</dt>
              <dd>${amountLabel}</dd>
              <dt>To</dt>
              <dd>${recipient}</dd>
            </dl>
            <div class="warning">
              <strong>Important:</strong> Blockchain transfers are irreversible. Make sure the recipient address is correct.
            </div>
            <p>This code expires in 10 minutes.</p>
            <p>If you didn't request this transfer, secure your account immediately.</p>
            <div class="footer">
              <p>&copy; ${new Date().getFullYear()} MOM AI. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `,
    text: `Your MOM AI transfer verification code is: ${code}\n\nTransfer: ${amountLabel} to ${recipient}\n\nThis code expires in 10 minutes.\n\nBlockchain transfers are irreversible. If you didn't request this, secure your account immediately.`,
  });
}

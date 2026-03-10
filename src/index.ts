import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import connectDB from "./config/database";
import config from "./config/env";

import authRoutes from "./routes/auth";
import userRoutes from "./routes/users";
import categoryRoutes from "./routes/categories";
import providerRoutes from "./routes/providers";
import appointmentRoutes from "./routes/appointments";
import bookingRoutes from "./routes/booking";
import webhookRoutes from "./routes/webhooks";
import searchRoutes from "./routes/search";
import integrationRoutes from "./routes/integrations";
import voiceRoutes from "./routes/voice";
import subscriptionRoutes from "./routes/subscription";
import tokenSpendRoutes from "./routes/tokenSpend";
import adminRoutes from "./routes/admin";
import { startScheduler } from "./services/scheduler";
import {
  getOrCreateInboundAgent,
  configurePhoneNumberForInbound,
} from "./services/retell";

const app = express();

connectDB();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/providers", providerRoutes);
app.use("/api/appointments", appointmentRoutes);
app.use("/api/booking", bookingRoutes);
app.use("/api/webhooks", webhookRoutes);
app.use("/api/search", searchRoutes);
app.use("/api/integrations", integrationRoutes);
app.use("/api/voice", voiceRoutes);
app.use("/api/subscription", subscriptionRoutes);
app.use("/api/tokens", tokenSpendRoutes);
app.use("/api/admin", adminRoutes);

app.use((_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled error:", err);
  res.status(500).json({
    success: false,
    message: "Internal server error",
    ...(config.nodeEnv === "development" && { error: err.message }),
  });
});

const PORT = config.port;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT} in ${config.nodeEnv} mode`);

  startScheduler();

  // Set up inbound call handling (provider callbacks)
  (async () => {
    try {
      const inboundAgentId = await getOrCreateInboundAgent();
      await configurePhoneNumberForInbound(inboundAgentId);
      console.log("[Startup] Inbound call handling configured successfully");
    } catch (error) {
      console.error(
        "[Startup] Failed to configure inbound call handling:",
        error,
      );
      // Non-fatal - server continues to run, inbound calls just won't work
    }
  })();
});

export default app;
